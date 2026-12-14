// Pure helpers for /reminder (no DB, no network) so scripts/test-reminder.mjs
// can run them directly. Board #9 (post at the event time), #10 (calendar
// from the link).

export const TZ = 'America/Vancouver'
export const MAX_AHEAD_DAYS = 120 // Slack's chat.scheduleMessage limit
const ALL_DAY_HOUR = 9 // all-day events: the reminder posts at 9:00 Vancouver time the day before
const LEAD_SECONDS = 86400 // reminders post one day before the event (board #11)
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

// When the reminder should post: one day before the event (all-day events:
// 9:00 Vancouver the day before).
export function reminderTimeFor(start) {
  const day = String(start || '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (day) return nineAm(day, -1)
  const startAt = postTimeFor(start)
  return startAt == null ? null : startAt - LEAD_SECONDS
}

// Decide whether a reminder for this start can be booked. Returns
// { ok: true, postAt, early } or { ok: false, reason: 'past' | 'too_far' | 'no_time' }.
// If the event is less than a day away (but hasn't started), the reminder posts
// about a minute from now; early: true marks that.
export function scheduleDecision(start, nowSeconds = Math.floor(Date.now() / 1000)) {
  const startAt = postTimeFor(start)
  const dayBefore = reminderTimeFor(start)
  if (startAt == null || dayBefore == null) return { ok: false, reason: 'no_time' }
  if (startAt <= nowSeconds + MIN_LEAD_SECONDS) return { ok: false, reason: 'past', postAt: startAt }
  const soonest = nowSeconds + MIN_LEAD_SECONDS + 10
  const postAt = Math.max(dayBefore, soonest)
  if (postAt - nowSeconds > MAX_AHEAD_DAYS * 86400) return { ok: false, reason: 'too_far', postAt }
  return { ok: true, postAt, early: postAt > dayBefore }
}

// Human Vancouver time for unix seconds.
export function fmtPostAt(postAt) {
  return new Date(postAt * 1000).toLocaleString('en-CA', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

// Why a reminder couldn't be booked, for the DM.
export function reasonText(decision) {
  if (decision.reason === 'past') return "the event's start time has already passed"
  if (decision.reason === 'too_far') return `the event is more than ${MAX_AHEAD_DAYS} days away (${fmtPostAt(decision.postAt)}), and Slack can only book messages up to ${MAX_AHEAD_DAYS} days ahead`
  return "the event has no start time I can read"
}

// scheduleMessage has no link_names, so write @channel / @here / @everyone
// in Slack's own format.
export function broadcastTags(text) {
  return String(text).replace(/(^|[^\w<])@(channel|here|everyone)(?![\w.-])/gi, (_, pre, word) => `${pre}<!${word.toLowerCase()}>`)
}
