// Pure helpers for /reminder (no DB, no network) so scripts/test-reminder.mjs
// can run them directly. Board #9 (post at the event time), #10 (calendar
// from the link), #12 (how early the reminder posts).
import { isEmptyRichText, richTextFallback } from './reminderRichText.js'

export const TZ = 'America/Vancouver'
export const MAX_AHEAD_DAYS = 120 // Slack's chat.scheduleMessage limit
const ALL_DAY_HOUR = 9 // all-day events count as starting at 9:00 Vancouver time
const HOUR = 3600
const DAY = 86400
export const DEFAULT_LEAD_SECONDS = DAY // one day before the event (board #11)

// The "When to send" choices in the /reminder form (board #12). value is the
// number of seconds before the event start.
export const LEAD_OPTIONS = [
  { value: 0, label: 'At the event time' },
  { value: HOUR, label: '1 hour before' },
  { value: 3 * HOUR, label: '3 hours before' },
  { value: DAY, label: '1 day before' },
  { value: 2 * DAY, label: '2 days before' },
  { value: 3 * DAY, label: '3 days before' },
  { value: 7 * DAY, label: '1 week before' },
]

// The form sends the chosen value back as text. Anything that isn't one of
// the choices (or a reminder saved before #12) means one day.
export function leadSecondsFor(value) {
  const n = Number(value)
  return value != null && value !== '' && LEAD_OPTIONS.some((o) => o.value === n) ? n : DEFAULT_LEAD_SECONDS
}

// Reads the submitted /reminder form (Slack's view.state.values). Each field
// sits at values[block].value. The Channel dropdown is the only thing that
// decides where the message posts (board #13): the channel /reminder was typed
// in is never read, it only pre-fills the dropdown.
// The Message box is a rich text input (board #14): its block comes back as
// richText (without block_id), and message is its plain text. A plain string
// value (the old text box) still works, with no richText.
export function readReminderForm(values) {
  const text = (block) => (values?.[block]?.value?.value || '').trim()
  const rich = values?.message?.value?.rich_text_value
  let richText = null
  if (rich?.type === 'rich_text' && Array.isArray(rich.elements) && !isEmptyRichText(rich)) {
    richText = { ...rich }
    delete richText.block_id
  }
  return {
    channel: values?.channel?.value?.selected_conversation || '',
    message: richText ? richTextFallback(richText) : text('message'),
    ...(richText ? { richText } : {}),
    link: text('link'),
    leadSeconds: leadSecondsFor(values?.lead?.value?.selected_option?.value),
  }
}
const MIN_LEAD_SECONDS = 60 // Slack refuses a post_at in the past; keep a small margin

// Google event ids: base32hex chars, plus `_` for one instance of a repeating event.
const EVENT_ID_RE = /^[a-zA-Z0-9_]{5,1024}$/

// Google shortens the calendar part of an eid. Expand the known short forms.
const CALENDAR_SUFFIXES = {
  g: 'group.calendar.google.com',
  v: 'group.v.calendar.google.com',
  m: 'gmail.com',
}

export function expandCalendarId(id) {
  if (!id) return null
  const at = id.lastIndexOf('@')
  if (at === -1) return id
  const domain = id.slice(at + 1)
  return CALENDAR_SUFFIXES[domain] ? `${id.slice(0, at)}@${CALENDAR_SUFFIXES[domain]}` : id
}

// An eid is base64 of "<eventId> <calendarId>". Returns { eventId, calendarId }
// (calendarId may be null) or null when it isn't an event eid.
export function decodeEid(eid) {
  try {
    let b64 = eid.replace(/-/g, '+').replace(/_/g, '/')
    while (b64.length % 4) b64 += '='
    const [eventId, calendarId] = Buffer.from(b64, 'base64').toString('utf8').trim().split(/\s+/)
    if (!EVENT_ID_RE.test(eventId || '')) return null
    return { eventId, calendarId: calendarId?.includes('@') ? expandCalendarId(calendarId) : null }
  } catch {
    return null
  }
}

// Read a Google Calendar event link. The eid sits in ?eid=… or in the last
// path segment of /r/eventedit/… or /r/event/…. Anything else (a plain event
// name, another site) returns null.
export function parseEventLink(input) {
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

function vancouverHour(ms) {
  return Number(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, hour: 'numeric', hour12: false }).format(new Date(ms)))
}

// 9:00 Vancouver on a YYYY-MM-DD date, shifted by dayOffset days, as unix seconds.
function nineAm(day, dayOffset = 0) {
  // 9:00 in Vancouver is 16:00 UTC (summer) or 17:00 UTC (winter).
  for (const utcHour of [ALL_DAY_HOUR + 7, ALL_DAY_HOUR + 8]) {
    const ms = Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3]) + dayOffset, utcHour)
    if (vancouverHour(ms) === ALL_DAY_HOUR) return Math.floor(ms / 1000)
  }
  return null
}

// Unix seconds when the event starts. start is Google's value: an ISO
// dateTime, or a bare YYYY-MM-DD for all-day events (9:00 that day).
export function postTimeFor(start) {
  if (!start) return null
  const day = String(start).match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (day) {
    for (const utcHour of [ALL_DAY_HOUR + 7, ALL_DAY_HOUR + 8]) {
      const ms = Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3]), utcHour)
      if (vancouverHour(ms) === ALL_DAY_HOUR) return Math.floor(ms / 1000)
    }
    return null
  }
  const ms = new Date(start).getTime()
  return isNaN(ms) ? null : Math.floor(ms / 1000)
}

// When the reminder should post: leadSeconds before the event start. All-day
// events start at 9:00 Vancouver, so whole days early is 9:00 on the earlier
// day (also across a clock change).
export function reminderTimeFor(start, leadSeconds = DEFAULT_LEAD_SECONDS) {
  const day = String(start || '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (day && leadSeconds % DAY === 0) return nineAm(day, -leadSeconds / DAY)
  const startAt = postTimeFor(start)
  return startAt == null ? null : startAt - leadSeconds
}

// Decide whether a reminder for this start can be booked. Returns
// { ok: true, postAt, early } or { ok: false, reason: 'past' | 'too_far' | 'no_time' }.
// If the chosen send time has already gone by (but the event hasn't started),
// the reminder posts about a minute from now; early: true marks that.
export function scheduleDecision(start, nowSeconds = Math.floor(Date.now() / 1000), leadSeconds = DEFAULT_LEAD_SECONDS) {
  const startAt = postTimeFor(start)
  const target = reminderTimeFor(start, leadSeconds)
  if (startAt == null || target == null) return { ok: false, reason: 'no_time' }
  if (startAt <= nowSeconds + MIN_LEAD_SECONDS) return { ok: false, reason: 'past', postAt: startAt }
  const soonest = nowSeconds + MIN_LEAD_SECONDS + 10
  const postAt = Math.max(target, soonest)
  if (postAt - nowSeconds > MAX_AHEAD_DAYS * DAY) return { ok: false, reason: 'too_far', postAt }
  return { ok: true, postAt, early: postAt > target }
}

// Human Vancouver time for unix seconds.
export function fmtPostAt(postAt) {
  return new Date(postAt * 1000).toLocaleString('en-CA', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

// Why a reminder couldn't be booked, for the DM.
export function reasonText(decision) {
  if (decision.reason === 'past') return "the event's start time has already passed"
  if (decision.reason === 'too_far') return `it would post more than ${MAX_AHEAD_DAYS} days from now (${fmtPostAt(decision.postAt)}), and Slack can only book messages up to ${MAX_AHEAD_DAYS} days ahead`
  return "the event has no start time I can read"
}

// scheduleMessage has no link_names, so write @channel / @here / @everyone
// in Slack's own format.
export function broadcastTags(text) {
  return String(text).replace(/(^|[^\w<])@(channel|here|everyone)(?![\w.-])/gi, (_, pre, word) => `${pre}<!${word.toLowerCase()}>`)
}
