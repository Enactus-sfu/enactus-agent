// Checks the pure /reminder helpers: eid decoding (board #10) and when a
// reminder gets booked (board #9). Run: node scripts/test-reminder.mjs
import assert from 'node:assert/strict'
import { parseEventLink, decodeEid, scheduleDecision, postTimeFor, broadcastTags, leadSecondsFor, readReminderForm, LEAD_OPTIONS } from '../lib/reminderTime.js'
import { isEmptyRichText, mentionTokens, convertMentions, richTextFallback } from '../lib/reminderRichText.js'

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

// --- how early it posts (board #12) ---
const H = 3600, D = 86400
t('no choice, junk, or an old saved reminder → one day', () => {
  for (const v of [undefined, null, '', 'abc', '12345']) assert.equal(leadSecondsFor(v), D)
  assert.equal(scheduleDecision('2026-12-16T18:00:00-08:00', now).postAt, scheduleDecision('2026-12-16T18:00:00-08:00', now, D).postAt)
})
t('every form choice reads back as its own number of seconds', () => {
  for (const o of LEAD_OPTIONS) assert.equal(leadSecondsFor(String(o.value)), o.value)
  assert.equal(leadSecondsFor('0'), 0)
})
t('timed event: at the event time / 1 hour / 3 days / 1 week before', () => {
  const start = '2026-12-25T18:00:00-08:00'
  const startAt = Date.UTC(2026, 11, 26, 2) / 1000
  assert.equal(scheduleDecision(start, now, 0).postAt, startAt)
  assert.equal(scheduleDecision(start, now, H).postAt, startAt - H)
  assert.equal(scheduleDecision(start, now, 3 * D).postAt, startAt - 3 * D)
  assert.equal(scheduleDecision(start, now, 7 * D).postAt, startAt - 7 * D)
})
t('all-day event: 0 → 9:00 that day; 3 hours → 6:00 that day; 1 week → 9:00 a week earlier', () => {
  assert.equal(scheduleDecision('2026-12-25', now, 0).postAt, Date.UTC(2026, 11, 25, 17) / 1000)
  assert.equal(scheduleDecision('2026-12-25', now, 3 * H).postAt, Date.UTC(2026, 11, 25, 14) / 1000)
  assert.equal(scheduleDecision('2026-12-25', now, 7 * D).postAt, Date.UTC(2026, 11, 18, 17) / 1000)
})
t('all-day event a week early across the spring clock change → still 9:00', () => {
  const later = Math.floor(Date.UTC(2027, 2, 1) / 1000)
  assert.equal(scheduleDecision('2027-03-17', later, 7 * D).postAt, Date.UTC(2027, 2, 10, 17) / 1000) // Mar 10 is still PST
})
t('chosen send time already gone by → posts about a minute from now (early)', () => {
  const d = scheduleDecision('2026-12-16T18:00:00-08:00', now, 7 * D)
  assert.equal(d.ok, true)
  assert.equal(d.early, true)
  assert.ok(d.postAt > now && d.postAt <= now + 120)
})
t('event past the 120-day limit, but a week early lands inside it → booked', () => {
  assert.equal(scheduleDecision('2027-04-16T10:00:00-07:00', now, 0).reason, 'too_far') // 123 days
  assert.equal(scheduleDecision('2027-04-16T10:00:00-07:00', now, 7 * D).ok, true)
})

// --- broadcast tags ---
t('@channel/@here/@everyone become Slack tags; emails and <@U> untouched', () => {
  assert.equal(broadcastTags('@here meeting! cc @Channel, a@everyone.com <@U1>'), '<!here> meeting! cc <!channel>, a@everyone.com <@U1>')
})

// --- reading the submitted form (board #13) ---
// The shape Slack sends on Send: view.state.values[block][action_id].
const form = ({ channel, message = 'Hours are due', link, lead } = {}) => ({
  channel: { value: { type: 'conversations_select', ...(channel ? { selected_conversation: channel } : {}) } },
  message: { value: { type: 'plain_text_input', value: message } },
  link: { value: { type: 'plain_text_input', value: link ?? null } },
  lead: { value: { type: 'static_select', selected_option: lead == null ? null : { value: String(lead) } } },
})
t('the Channel dropdown decides where it posts: picked channel B → B', () => {
  assert.equal(readReminderForm(form({ channel: 'C_ANNOUNCEMENTS' })).channel, 'C_ANNOUNCEMENTS')
  assert.equal(readReminderForm(form({ channel: 'C_AGENT_TEST' })).channel, 'C_AGENT_TEST')
})
t('nothing else in the form can set the channel; an empty dropdown means no channel', () => {
  const values = { ...form(), channel_id: 'C_TYPED_HERE', message: { value: { type: 'plain_text_input', value: 'post in <#C_OTHER>' } } }
  assert.equal(readReminderForm(values).channel, '')
  assert.equal(readReminderForm(undefined).channel, '')
})
t('message, link and "When to send" are read from inside each field (regression 2026-12-13)', () => {
  const got = readReminderForm(form({ channel: 'C1', message: '  Hi @channel!  ', link: ' https://calendar.google.com/x ', lead: 3600 }))
  assert.deepEqual(got, { channel: 'C1', message: 'Hi @channel!', link: 'https://calendar.google.com/x', leadSeconds: 3600 })
  assert.deepEqual(readReminderForm(form({ channel: 'C1' })), { channel: 'C1', message: 'Hours are due', link: '', leadSeconds: 86400 })
})

// --- the rich text Message box (board #14) ---
const txt = (text, style) => ({ type: 'text', text, ...(style ? { style } : {}) })
const sec = (...elements) => ({ type: 'rich_text_section', elements })
const rich = (...elements) => ({ type: 'rich_text', elements })
const ids = new Map([['naia', 'U_NAIA'], ['caleb.wu', 'U_CALEB']])
t('a link keeps its url and its label', () => {
  const link = { type: 'link', url: 'https://enactus.ca/signup', text: 'Sign up here' }
  const got = convertMentions(rich(sec(txt('Please '), link, txt(' @channel'))), ids)
  assert.deepEqual(got.elements[0].elements[1], link)
})
t('a typed @channel in text becomes a broadcast; the text around it stays', () => {
  const got = convertMentions(rich(sec(txt('Hi @channel, meeting at 5. @Here.'))), ids)
  assert.deepEqual(got.elements[0].elements, [
    txt('Hi '), { type: 'broadcast', range: 'channel' }, txt(', meeting at 5. '), { type: 'broadcast', range: 'here' }, txt('.'),
  ])
})
t('existing broadcast and user elements stay unchanged', () => {
  const block = rich(sec({ type: 'broadcast', range: 'here' }, txt(' '), { type: 'user', user_id: 'U_X' }))
  assert.deepEqual(convertMentions(block, ids), block)
})
t('@name with one match becomes a user; no match or ambiguous stays as typed', () => {
  // The lookup only holds names with exactly one match (board #8), so "caleb" (two Calebs) is missing.
  const got = convertMentions(rich(sec(txt('@naia and @caleb.wu, cc @caleb @nobody a@naia.com'))), ids)
  assert.deepEqual(got.elements[0].elements, [
    { type: 'user', user_id: 'U_NAIA' }, txt(' and '), { type: 'user', user_id: 'U_CALEB' }, txt(', cc @caleb @nobody a@naia.com'),
  ])
  assert.deepEqual(mentionTokens(rich(sec(txt('@naia @channel @caleb @naia')))), ['naia', 'caleb'])
})
t('code blocks and code text are not converted', () => {
  const block = rich(
    { type: 'rich_text_preformatted', elements: [txt('@channel @naia')] },
    sec(txt('@here @naia', { code: true })),
  )
  assert.deepEqual(convertMentions(block, ids), block)
  assert.deepEqual(mentionTokens(block), [])
})
t('text in a list is converted and the list keeps its style', () => {
  const list = { type: 'rich_text_list', style: 'bullet', indent: 0, elements: [sec(txt('ask @naia')), sec(txt('@everyone'))] }
  const got = convertMentions(rich(list), ids).elements[0]
  assert.equal(got.style, 'bullet')
  assert.deepEqual(got.elements, [sec(txt('ask '), { type: 'user', user_id: 'U_NAIA' }), sec({ type: 'broadcast', range: 'everyone' })])
})
t('an empty block and a spaces-only block count as empty', () => {
  assert.equal(isEmptyRichText(rich()), true)
  assert.equal(isEmptyRichText(rich(sec(txt('  \n ')))), true)
  assert.equal(isEmptyRichText(rich(sec({ type: 'emoji', name: 'tada' }))), false)
})
t('the fallback text of a link, a mention and a list is readable', () => {
  const block = rich(
    sec(txt('Hours due', { bold: true }), txt(' '), { type: 'broadcast', range: 'channel' }, txt(' <3 & '), { type: 'link', url: 'https://x.ca', text: 'the form' }, txt('\n')),
    { type: 'rich_text_list', style: 'ordered', elements: [sec(txt('ask '), { type: 'user', user_id: 'U1' }), sec({ type: 'emoji', name: 'tada' })] },
  )
  assert.equal(richTextFallback(block), 'Hours due <!channel> &lt;3 &amp; <https://x.ca|the form>\n1. ask <@U1>\n2. :tada:')
})
t('the form reads rich_text_value (without block_id), and still reads a plain string', () => {
  const block = { type: 'rich_text', block_id: 'abc', elements: [sec(txt('See '), { type: 'link', url: 'https://x.ca', text: 'this' })] }
  const values = { ...form({ channel: 'C1' }), message: { value: { type: 'rich_text_input', rich_text_value: block } } }
  const got = readReminderForm(values)
  assert.equal(got.message, 'See <https://x.ca|this>')
  assert.deepEqual(got.richText, { type: 'rich_text', elements: block.elements })
  assert.equal(block.block_id, 'abc')
  const plain = readReminderForm(form({ channel: 'C1', message: ' Hi ' }))
  assert.equal(plain.message, 'Hi')
  assert.equal(plain.richText, undefined)
  const blank = { ...form({ channel: 'C1' }), message: { value: { type: 'rich_text_input', rich_text_value: rich(sec(txt('  '))) } } }
  assert.equal(readReminderForm(blank).message, '')
  assert.equal(readReminderForm({ ...form({ channel: 'C1' }), message: { value: { type: 'rich_text_input' } } }).message, '')
})

console.log(`\n${n} passed`)
