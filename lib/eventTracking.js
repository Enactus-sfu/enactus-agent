import { connectDB } from './mongodb'
import { getCalendarEvent } from './calendar'
import { getSetting, setSetting } from './settings'
import { dmUser, scheduleText, scheduleRichText, deleteScheduled } from './slack'
import { alertBotLog } from './botlog'
import { TZ, postTimeFor, scheduleDecision, fmtPostAt, reasonText, leadSecondsFor } from './reminderTime'
import TrackedEvent from './models/TrackedEvent'

// /reminder with an event link (board #9, #10, #12): read the event from the
// calendar in the link, book the message ahead of the event start, and re-check
// once a day (one events.get per event) to move or cancel the booking.

const LAST_RUN_KEY = 'eventCheckLastRun' // Settings key: Vancouver date of the last daily check

export { parseEventLink } from './reminderTime'

function when(t = {}) {
  return t.dateTime || t.date || ''
}

// The details we save and compare.
function snapshot(ev) {
  return {
    title: ev.summary || '',
    start: when(ev.start),
    end: when(ev.end),
    location: ev.location || '',
  }
}

const LABELS = { title: 'Title', start: 'Start', end: 'End', location: 'Location' }

// Human time in Vancouver. All-day events are a bare YYYY-MM-DD.
function fmtTime(v) {
  if (!v) return '(none)'
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return `${v} (all day)`
  const d = new Date(v)
  if (isNaN(d)) return v
  return d.toLocaleString('en-CA', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function fmtField(key, v) {
  if (key === 'start' || key === 'end') return fmtTime(v)
  return v || '(none)'
}

const status = (e) => Number(e?.code || e?.status || e?.response?.status)
const isGone = (e) => [404, 410].includes(status(e))

function titleLink(doc) {
  const title = doc.title || '(untitled)'
  return doc.htmlLink ? `<${doc.htmlLink}|${title}>` : `*${title}*`
}

function describe(doc) {
  const where = doc.location ? ` · ${doc.location}` : ''
  return `${titleLink(doc)} · ${fmtTime(doc.start)} → ${fmtTime(doc.end)}${where}`
}

function vancouverDate() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

function notSharedText(calendarId) {
  const bot = process.env.GOOGLE_CLIENT_EMAIL || 'the bot\'s Google service account'
  return `:x: I can't read that event, so nothing was booked. The calendar${calendarId ? ` (\`${calendarId}\`)` : ''} may not be shared with me. In Google Calendar, open the calendar's settings, share it with \`${bot}\` and pick "See all event details", then send the reminder again.`
}

function slackFailText(channel, e) {
  if (e.code === 'not_in_channel' || e.code === 'channel_not_found') {
    return `:x: I couldn't book your reminder in <#${channel}>. Invite me first with \`/invite @Enactus Agent\`, then send it again.`
  }
  return `:x: I couldn't book your reminder in <#${channel}> (${e.code || e.message}).`
}

// Submit with a link: read the event, book the message leadSeconds before its
// start, save it, and DM the person. Every outcome ends in exactly one DM to userId.
// richText is the form's rich text block (board #14); without it, message posts as plain text.
export async function bookReminder({ userId, channel, message, richText, eventId, calendarId, leadSeconds }) {
  const lead = leadSecondsFor(leadSeconds)
  const calId = calendarId || process.env.GOOGLE_CALENDAR_ID
  let ev
  try {
    ev = await getCalendarEvent(eventId, calId)
  } catch (e) {
    if ([403, 404, 410].includes(status(e))) return dmUser(userId, notSharedText(calId))
    throw e
  }
  if (ev.status === 'cancelled') return dmUser(userId, ":x: That event is cancelled, so nothing was booked.")

  const snap = snapshot(ev)
  const decision = scheduleDecision(snap.start, undefined, lead)
  if (!decision.ok) return dmUser(userId, `:x: I didn't book your reminder because ${reasonText(decision)}.`)

  let booked
  try {
    booked = richText ? await scheduleRichText(channel, richText, decision.postAt) : await scheduleText(channel, message, decision.postAt)
  } catch (e) {
    return dmUser(userId, slackFailText(channel, e))
  }

  await connectDB()
  const doc = await TrackedEvent.findOneAndUpdate(
    { eventId },
    {
      $set: { ...snap, calendarId: calId, htmlLink: ev.htmlLink, lastCheckedAt: new Date() },
      $addToSet: { watchers: userId },
      $push: { reminders: { channel, text: booked.text, ...(booked.richText ? { richText: booked.richText } : {}), scheduledMessageId: booked.id, postAt: decision.postAt, leadSeconds: lead, createdBy: userId } },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).lean()
  return dmUser(userId, `:calendar: Booked for ${fmtPostAt(decision.postAt)} in <#${channel}> (${titleLink(doc)}).`)
}

// DM everyone who added this event. One failed DM doesn't stop the others.
async function dmWatchers(doc, text) {
  for (const id of doc.watchers || []) {
    await dmUser(id, text).catch((e) => alertBotLog(`event tracking: couldn't DM ${id}: ${e.message}`))
  }
}

async function cancelBookings(doc) {
  for (const r of doc.reminders || []) await deleteScheduled(r.channel, r.scheduledMessageId)
}

// Move each booked message to follow the new start, keeping how early each one
// was set to post. A reminder booked before board #14 has no richText and
// moves as plain text. Returns lines for the change DM (moved, or dropped because
// it couldn't be moved).
async function rebook(doc) {
  const notes = []
  const kept = []
  const now = Math.floor(Date.now() / 1000)
  for (const r of doc.reminders || []) {
    // Already posted (reminders go out ahead of the event): never post it twice.
    if (r.postAt && r.postAt <= now) continue
    const decision = scheduleDecision(doc.start, now, leadSecondsFor(r.leadSeconds))
    await deleteScheduled(r.channel, r.scheduledMessageId)
    if (!decision.ok) {
      notes.push(`• The reminder in <#${r.channel}> was cancelled because ${reasonText(decision)}.`)
      continue
    }
    try {
      const booked = r.richText
        ? await scheduleRichText(r.channel, r.richText, decision.postAt)
        : await scheduleText(r.channel, r.text, decision.postAt)
      r.scheduledMessageId = booked.id
      r.postAt = decision.postAt
      kept.push(r)
      notes.push(`• The reminder in <#${r.channel}> moved to ${fmtPostAt(decision.postAt)}.`)
    } catch (e) {
      notes.push(`• I couldn't move the reminder in <#${r.channel}> (${e.code || e.message}), so it was cancelled.`)
    }
  }
  doc.reminders = kept
  return notes
}

// One events.get per tracked event (none once its start has passed).
// Start passed → the message has posted: remove the record, no DM.
// Deleted/cancelled → cancel bookings, one DM, stop tracking.
// Changed → save, move bookings if the start moved, one DM old → new.
// Unchanged → nothing.
export async function checkTrackedEvents() {
  await connectDB()
  const events = await TrackedEvent.find({})
  const out = { checked: 0, changed: 0, removed: 0, done: 0, failed: 0 }
  const now = Math.floor(Date.now() / 1000)

  for (const doc of events) {
    try {
      const startAt = postTimeFor(doc.start)
      if (startAt != null && startAt <= now) {
        await TrackedEvent.deleteOne({ _id: doc._id })
        out.done++
        continue
      }

      let ev = null
      try {
        ev = await getCalendarEvent(doc.eventId, doc.calendarId)
      } catch (e) {
        if (!isGone(e)) throw e
      }
      out.checked++

      if (!ev || ev.status === 'cancelled') {
        await cancelBookings(doc)
        const booked = doc.reminders?.length ? ' I cancelled the reminders booked for it.' : ''
        await dmWatchers(doc, `:wastebasket: Tracked event *${doc.title || doc.eventId}* (${fmtTime(doc.start)}) was deleted or cancelled.${booked} I've stopped tracking it.`)
        await TrackedEvent.deleteOne({ _id: doc._id })
        out.removed++
        continue
      }

      const next = snapshot(ev)
      const diffs = Object.keys(LABELS).filter((k) => (doc[k] || '') !== next[k])
      doc.lastCheckedAt = new Date()
      if (ev.htmlLink) doc.htmlLink = ev.htmlLink

      if (diffs.length) {
        const lines = diffs.map((k) => `• ${LABELS[k]}: ${fmtField(k, doc[k])} → ${fmtField(k, next[k])}`)
        Object.assign(doc, next)
        if (diffs.includes('start') && doc.reminders?.length) lines.push(...(await rebook(doc)))
        await doc.save()
        await dmWatchers(doc, `:calendar: A tracked event changed: ${describe(doc)}\n${lines.join('\n')}`)
        out.changed++
      } else {
        await doc.save()
      }
    } catch (e) {
      out.failed++
      await alertBotLog(`event tracking: couldn't check \`${doc.eventId}\` (${doc.title || 'untitled'}): ${e.message}`)
    }
  }
  return out
}

// The daily check, gated to once per Vancouver day (the cron it rides fires
// twice a day across daylight saving). Never throws: failures go to #bot-logs.
export async function runDailyEventCheck() {
  try {
    const today = vancouverDate()
    if ((await getSetting(LAST_RUN_KEY)) === today) return { skipped: `already ran ${today}` }
    // Claim the day first, so an overlapping run can't double-DM.
    await setSetting(LAST_RUN_KEY, today)
    return await checkTrackedEvents()
  } catch (e) {
    console.error('[event tracking]', e)
    await alertBotLog(`daily event check failed: ${e.message}`)
    return { error: e.message }
  }
}
