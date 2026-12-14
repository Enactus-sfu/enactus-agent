import { connectDB } from './mongodb'
import { getCalendarEvent } from './calendar'
import { getSetting, setSetting } from './settings'
import { dmUser } from './slack'
import { alertBotLog } from './botlog'
import TrackedEvent from './models/TrackedEvent'

// Event tracking for /reminder (board #2–#4). Events come from the team
// calendar (GOOGLE_CALENDAR_ID) and are picked by link only, never by name.
// One events.get per tracked event per day.

const TZ = 'America/Vancouver'
const LAST_RUN_KEY = 'eventCheckLastRun' // Settings key: Vancouver date of the last daily check

// Google event ids: base32hex chars, plus `_` for one instance of a repeating event.
const EVENT_ID_RE = /^[a-zA-Z0-9_]{5,1024}$/

function decodeEid(eid) {
  try {
    let b64 = eid.replace(/-/g, '+').replace(/_/g, '/')
    while (b64.length % 4) b64 += '='
    const [id] = Buffer.from(b64, 'base64').toString('utf8').split(' ')
    return EVENT_ID_RE.test(id) ? id : null
  } catch {
    return null
  }
}

// Pull the event id out of a Google Calendar event link. Links carry a base64
// `eid` ("<eventId> <calendarEmail>"), either as ?eid=… or as the last path
// segment of /r/eventedit/… or /r/event/…. Returns null for anything else,
// including a plain event name.
export function eventIdFromLink(input) {
  const s = String(input || '').trim().replace(/^<|>$/g, '').split('|')[0]
  let url
  try {
    url = new URL(s)
  } catch {
    return null
  }
  if (!/(^|\.)google\.com$/.test(url.hostname)) return null
  const eid = url.searchParams.get('eid') || url.pathname.match(/\/event(?:edit)?\/([^/?#]+)/)?.[1]
  return eid ? decodeEid(eid) : null
}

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

function isGone(e) {
  const code = e?.code || e?.status || e?.response?.status
  return [404, 410, '404', '410'].includes(code)
}

function describe(doc) {
  const title = doc.title || '(untitled)'
  const link = doc.htmlLink ? `<${doc.htmlLink}|${title}>` : `*${title}*`
  const where = doc.location ? ` · ${doc.location}` : ''
  return `${link} · ${fmtTime(doc.start)} → ${fmtTime(doc.end)}${where}`
}

function vancouverDate() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

// Read the event once and save it, adding userId to its watchers. Returns the DM text.
export async function trackEvent(eventId, userId) {
  let ev
  try {
    ev = await getCalendarEvent(eventId)
  } catch (e) {
    if (isGone(e)) return ":x: I can't find that event on the Enactus team calendar, so I'm not tracking it."
    throw e
  }
  if (ev.status === 'cancelled') return ":x: That event is cancelled, so I'm not tracking it."
  await connectDB()
  const doc = await TrackedEvent.findOneAndUpdate(
    { eventId },
    { $set: { ...snapshot(ev), calendarId: process.env.GOOGLE_CALENDAR_ID, htmlLink: ev.htmlLink, lastCheckedAt: new Date() }, $addToSet: { watchers: userId } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).lean()
  return `:calendar: Tracking ${describe(doc)}\nI'll check it once a day and DM you if it changes.`
}

// DM everyone who added this event. One failed DM doesn't stop the others.
async function dmWatchers(doc, text) {
  for (const id of doc.watchers || []) {
    await dmUser(id, text).catch((e) => alertBotLog(`event tracking: couldn't DM ${id}: ${e.message}`))
  }
}

// One events.get per tracked event. Changed → save + one DM old → new.
// Deleted/cancelled → one DM + stop tracking. Unchanged → nothing.
export async function checkTrackedEvents() {
  await connectDB()
  const events = await TrackedEvent.find({})
  const out = { checked: 0, changed: 0, removed: 0, failed: 0 }

  for (const doc of events) {
    try {
      let ev = null
      try {
        ev = await getCalendarEvent(doc.eventId)
      } catch (e) {
        if (!isGone(e)) throw e
      }
      out.checked++

      if (!ev || ev.status === 'cancelled') {
        await dmWatchers(doc, `:wastebasket: Tracked event *${doc.title || doc.eventId}* (${fmtTime(doc.start)}) was deleted or cancelled. I've stopped tracking it.`)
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
