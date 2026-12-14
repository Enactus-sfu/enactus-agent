// Checks the pure /reminder helpers: eid decoding (board #10) and when a
// reminder gets booked (board #9). Run: node scripts/test-reminder.mjs
import assert from 'node:assert/strict'
import { parseEventLink, decodeEid, scheduleDecision, postTimeFor, broadcastTags } from '../lib/reminderTime.js'

const eid = (s) => Buffer.from(s).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
let n = 0
const t = (name, fn) => { fn(); n++; console.log('ok -', name) }

// --- eid decoding ---
t('short calendar id (@g) is expanded', () => {
  const link = `https://calendar.google.com/calendar/u/0/r/eventedit/${eid('abc123def456 c_9f8e7d@g')}`
  assert.deepEqual(parseEventLink(link), { eventId: 'abc123def456', calendarId: 'c_9f8e7d@group.calendar.google.com' })
})
t('full calendar id kept; ?eid= form works', () => {
  const link = `https://www.google.com/calendar/event?eid=${eid('abc123def456_20261216T020000Z team@group.calendar.google.com')}`
  assert.deepEqual(parseEventLink(link), { eventId: 'abc123def456_20261216T020000Z', calendarId: 'team@group.calendar.google.com' })
})
t('gmail short form (@m) is expanded', () => {
  assert.equal(decodeEid(eid('abc123def456 someone@m')).calendarId, 'someone@gmail.com')
})
t('eid without a calendar part → calendarId null (falls back)', () => {
  assert.deepEqual(decodeEid(eid('abc123def456')), { eventId: 'abc123def456', calendarId: null })
})
t('plain name and other sites are refused', () => {
  assert.equal(parseEventLink('Team meeting'), null)
  assert.equal(parseEventLink(`https://example.com/r/eventedit/${eid('abc123def456 x@g')}`), null)
})

// --- scheduling decisions ---
const now = Math.floor(Date.UTC(2026, 11, 13, 20) / 1000) // 2026-12-13 12:00 Vancouver
t('future timed event → booked one day before its start', () => {
  const d = scheduleDecision('2026-12-16T18:00:00-08:00', now)
  assert.equal(d.ok, true)
  assert.equal(d.early, false)
  assert.equal(d.postAt, Date.UTC(2026, 11, 16, 2) / 1000)
})
t('event less than a day away → posts about a minute from now (early)', () => {
  const d = scheduleDecision('2026-12-13T17:00:00-08:00', now)
  assert.equal(d.ok, true)
  assert.equal(d.early, true)
  assert.ok(d.postAt > now && d.postAt <= now + 120)
})
t('all-day event → reminder at 9:00 Vancouver the day before (winter)', () => {
  assert.equal(scheduleDecision('2026-12-20', now).postAt, Date.UTC(2026, 11, 19, 17) / 1000)
})
t('all-day event right after DST starts → 9:00 PDT the day before', () => {
  const later = Math.floor(Date.UTC(2027, 2, 1) / 1000)
  assert.equal(scheduleDecision('2027-03-15', later).postAt, Date.UTC(2027, 2, 14, 16) / 1000)
})
t('past start → not booked (past)', () => {
  assert.deepEqual(scheduleDecision('2026-12-13T09:00:00-08:00', now).reason, 'past')
})
t('more than 120 days ahead → not booked (too_far)', () => {
  assert.equal(scheduleDecision('2027-04-20T10:00:00-07:00', now).reason, 'too_far')
  assert.equal(scheduleDecision('2027-04-10T10:00:00-07:00', now).ok, true) // 117 days
})
t('all-day event → 9:00 Vancouver on that date (winter, PST)', () => {
  assert.equal(postTimeFor('2026-12-20'), Date.UTC(2026, 11, 20, 17) / 1000)
})
t('all-day event → 9:00 Vancouver on that date (summer, PDT)', () => {
  assert.equal(postTimeFor('2026-07-01'), Date.UTC(2026, 6, 1, 16) / 1000)
})
t('all-day event today after 9am → past', () => {
  assert.equal(scheduleDecision('2026-12-13', now).reason, 'past')
})

// --- broadcast tags ---
t('@channel/@here/@everyone become Slack tags; emails and <@U> untouched', () => {
  assert.equal(broadcastTags('@here meeting! cc @Channel, a@everyone.com <@U1>'), '<!here> meeting! cc <!channel>, a@everyone.com <@U1>')
})

console.log(`\n${n} passed`)
