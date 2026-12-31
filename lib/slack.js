import { getSetting } from './settings'
import { SPREADSHEET_ID } from './destinations'
import { broadcastTags } from './reminderTime'
import { mentionTokens, convertMentions, richTextFallback } from './reminderRichText'

const CHANNELS = {
  agent_test: 'agent-test',           // #agent-test
  marketing_execs: 'marketing-execs', // #marketing-execs
  finance: 'finance',                 // #finance
}

// Resolves where a notification should post. An explicit channel key/name wins;
// otherwise we read the channel picked in the app (Settings → financeChannel),
// falling back to #agent-test so notifications never silently vanish.
async function resolveChannel(settingKey, explicit, fallbackKey = 'agent_test') {
  if (explicit) return CHANNELS[explicit] ?? explicit
  try {
    const v = await getSetting(settingKey)
    if (v && typeof v === 'object' && v.id) return v.id
    if (typeof v === 'string' && v) return v
  } catch (err) {
    console.warn(`[slack] could not resolve channel for ${settingKey}:`, err?.message ?? err)
  }
  return CHANNELS[fallbackKey] ?? CHANNELS.agent_test
}

async function postMessage(channel, blocks) {
  const token = process.env.SLACK_BOT_TOKEN
  if (!token) throw new Error('SLACK_BOT_TOKEN is not defined')

  const res = await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ channel, blocks }),
  })

  const data = await res.json()
  if (!data.ok) throw new Error(`Slack error: ${data.error}`)
}

export async function postToSlack({ mode, message, name, email, fileUrls = [], channel = 'agent_test' }) {
  const slackChannel = CHANNELS[channel] ?? CHANNELS.agent_test

  const blocks = mode === 'message'
    ? [
        {
          type: 'section',
          text: { type: 'mrkdwn', text: `*Debug message:*\n${message}` },
        },
      ]
    : [
        {
          type: 'header',
          text: { type: 'plain_text', text: 'New Enactus Submission', emoji: true },
        },
        {
          type: 'section',
          fields: [
            { type: 'mrkdwn', text: `*Name:*\n${name}` },
            { type: 'mrkdwn', text: `*Email:*\n${email}` },
          ],
        },
        {
          type: 'section',
          text: { type: 'mrkdwn', text: `*Message:*\n${message}` },
        },
        ...(fileUrls.length > 0
          ? [{
              type: 'section',
              text: {
                type: 'mrkdwn',
                text: `*Files:*\n${fileUrls.map((url, i) => `<${url}|Attachment ${i + 1}>`).join('\n')}`,
              },
            }]
          : []),
        { type: 'divider' },
      ]

  await postMessage(slackChannel, blocks)
}

export async function postFinanceToSlack({ type, item, team, date, amount, etransferName, etransferEmail, receiptUrl, channel }) {
  const isReimbursement = type === 'reimbursement'
  const title = isReimbursement ? '🧾 New Reimbursement Request' : '💰 New Money Request'

  const blocks = [
    {
      type: 'header',
      text: { type: 'plain_text', text: title, emoji: true },
    },
    {
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: `*Item:*\n${item}` },
        { type: 'mrkdwn', text: `*Project/Portfolio:*\n${team}` },
        { type: 'mrkdwn', text: `*Amount:*\n$${amount}` },
        { type: 'mrkdwn', text: `*Date:*\n${date}` },
        { type: 'mrkdwn', text: `*E-transfer to:*\n${etransferName}` },
        { type: 'mrkdwn', text: `*E-transfer email:*\n${etransferEmail}` },
      ],
    },
    ...(receiptUrl
      ? [{
          type: 'section',
          text: { type: 'mrkdwn', text: `*Receipt:*\n<${receiptUrl}|View receipt>` },
        }]
      : []),
    {
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `<https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/edit|View in spreadsheet>`,
        },
      ],
    },
    { type: 'divider' },
  ]

  const target = await resolveChannel('financeChannel', channel, 'finance')
  await postMessage(target, blocks)
}

// Call a Slack Web API method with the bot token. Throws an Error whose `.code`
// is Slack's error string (e.g. not_in_channel) so callers can react to it.
export async function slackApi(method, body) {
  const token = process.env.SLACK_BOT_TOKEN
  if (!token) throw new Error('SLACK_BOT_TOKEN is not defined')
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({ ok: false, error: `http_${res.status}` }))
  if (!data.ok) {
    const err = new Error(`Slack ${method}: ${data.error}`)
    err.code = data.error
    throw err
  }
  return data
}

// Lowercase, no spaces/dots/dashes: "Caleb Wu" → "calebwu".
const norm = (s) => String(s || '').toLowerCase().replace(/[\s._-]+/g, '')

// Find the Slack user id for each typed @name (board #8). Matches, in order:
// username or display name, full name, then first name. A name gets an id
// only when exactly one person matches. Returns a Map of token → user id.
async function findPeople(tokens) {
  const ids = new Map()
  if (!tokens.length) return ids
  const res = await fetch('https://slack.com/api/users.list?limit=1000', {
    headers: { Authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}` },
  })
  const data = await res.json().catch(() => ({}))
  if (!data.ok) return ids
  const people = (data.members || []).filter((m) => !m.deleted && !m.is_bot && m.id !== 'USLACKBOT')

  const find = (token) => {
    const t = norm(token)
    const tiers = [
      (m) => norm(m.name) === t || norm(m.profile?.display_name) === t,
      (m) => norm(m.profile?.real_name || m.real_name) === t,
      (m) => norm((m.profile?.real_name || m.real_name || '').split(/\s+/)[0]) === t,
    ]
    for (const match of tiers) {
      const hits = people.filter(match)
      if (hits.length === 1) return hits[0].id
      if (hits.length > 1) return null
    }
    return null
  }

  for (const token of tokens) {
    const id = find(token)
    if (id) ids.set(token, id)
  }
  return ids
}

// Turn typed @names into real Slack tags (<@U123>). A bot's "@caleb" is plain
// text otherwise. Anything findPeople can't match is left as typed.
// @channel / @here / @everyone are untouched.
export async function resolveMentions(text) {
  const tokens = [...new Set((text.match(/(^|[^\w<])@([\w.-]+)/g) || []).map((m) => m.replace(/^[^@]*@/, '')))]
    .filter((t) => !['channel', 'here', 'everyone'].includes(t.toLowerCase()))
  const ids = await findPeople(tokens)

  let out = text
  for (const [token, id] of ids) {
    const esc = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    out = out.replace(new RegExp(`(^|[^\\w<])@${esc}(?![\\w.-])`, 'g'), `$1<@${id}>`)
  }
  return out
}

// A rich text block from the /reminder form (board #14) as a message: typed
// @names and @channel / @here / @everyone become real tags, and text is the
// plain fallback for notifications.
async function richMessage(block) {
  const ids = await findPeople(mentionTokens(block)).catch(() => new Map())
  const rich = convertMentions(block, ids)
  return { blocks: [rich], text: richTextFallback(rich) }
}

// Post plain text in a channel as the Enactus Agent. link_names lets a typed
// @channel / @here notify like it does when a person sends it; resolveMentions
// turns typed @names into real tags.
export async function postText(channel, text) {
  const withTags = await resolveMentions(text).catch(() => text)
  return slackApi('chat.postMessage', { channel, text: withTags, link_names: true, unfurl_links: false })
}

// Book a message to post later (board #9). Mentions are resolved now, and
// @channel / @here / @everyone are written as Slack tags because
// scheduleMessage has no link_names. Returns { id, text }.
export async function scheduleText(channel, text, postAt) {
  const withTags = broadcastTags(await resolveMentions(text).catch(() => text))
  const data = await slackApi('chat.scheduleMessage', { channel, text: withTags, post_at: postAt, unfurl_links: false })
  return { id: data.scheduled_message_id, text: withTags }
}

// Post a rich text block (board #14) in a channel as the Enactus Agent.
export async function postRichText(channel, block) {
  return slackApi('chat.postMessage', { channel, ...(await richMessage(block)), unfurl_links: false })
}

// Book a rich text block to post later (board #9, #14). Returns
// { id, text, richText } with the block as booked.
export async function scheduleRichText(channel, block, postAt) {
  const msg = await richMessage(block)
  const data = await slackApi('chat.scheduleMessage', { channel, ...msg, post_at: postAt, unfurl_links: false })
  return { id: data.scheduled_message_id, text: msg.text, richText: msg.blocks[0] }
}

// Cancel a booked message. Returns false when Slack no longer has it (it
// already posted); other errors throw.
export async function deleteScheduled(channel, scheduledMessageId) {
  try {
    await slackApi('chat.deleteScheduledMessage', { channel, scheduled_message_id: scheduledMessageId })
    return true
  } catch (e) {
    if (e.code === 'invalid_scheduled_message_id') return false
    throw e
  }
}

// DM one person (opens the DM first; needs im:write).
export async function dmUser(userId, text) {
  const { channel } = await slackApi('conversations.open', { users: userId })
  return slackApi('chat.postMessage', { channel: channel.id, text, unfurl_links: false })
}
