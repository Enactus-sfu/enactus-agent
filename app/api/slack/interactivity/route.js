import { NextResponse, after } from 'next/server'
import { verifySlackRequest, canUseReminder } from '@/lib/slackAuth'
import { postText, dmUser } from '@/lib/slack'
import { alertBotLog } from '@/lib/botlog'
import { parseEventLink, bookReminder } from '@/lib/eventTracking'
import { leadSecondsFor } from '@/lib/reminderTime'

// Slack interactivity endpoint (buttons, modal submits). Today it handles one
// thing: the /reminder form submit (callback_id "reminder").

const LINK_HINT = "That isn't a Google Calendar event link. Open the event in Google Calendar and copy the link from your browser's address bar."

const value = (state, block) => state?.[block]?.value?.value
const empty = () => new NextResponse(null, { status: 200 })

// No link: post right away. With a link: book it ahead of the event, as early
// as the form's "When to send" says (board #9, #12).
async function sendReminder(userId, channel, message, event, leadSeconds) {
  if (event) return bookReminder({ userId, channel, message, leadSeconds, ...event })
  try {
    await postText(channel, message)
  } catch (e) {
    const fix = e.code === 'not_in_channel' || e.code === 'channel_not_found'
      ? ' Invite me first with `/invite @Enactus Agent`, then send it again.'
      : ` (${e.code || e.message})`
    await dmUser(userId, `:x: I couldn't post your reminder in <#${channel}>.${fix}`)
  }
}

export async function POST(req) {
  const raw = await req.text()
  if (!verifySlackRequest(raw, req.headers)) {
    return NextResponse.json({ error: 'bad signature' }, { status: 401 })
  }

  let payload
  try {
    payload = JSON.parse(new URLSearchParams(raw).get('payload') || '')
  } catch {
    return NextResponse.json({ error: 'bad payload' }, { status: 400 })
  }

  if (payload.type !== 'view_submission' || payload.view?.callback_id !== 'reminder') return empty()

  const userId = payload.user?.id
  if (!canUseReminder(userId)) {
    return NextResponse.json({ response_action: 'errors', errors: { message: "You're not on the list of people who can use /reminder. Ask Caleb to add you." } })
  }

  const state = payload.view.state?.values
  const channel = state?.channel?.value?.selected_conversation
  const message = (value(state, 'message') || '').trim()
  const link = (value(state, 'link') || '').trim()
  const leadSeconds = leadSecondsFor(state?.lead?.value?.selected_option?.value)

  const errors = {}
  if (!channel) errors.channel = 'Pick a channel.'
  if (!message) errors.message = 'Write a message.'
  const event = link ? parseEventLink(link) : null
  if (link && !event) errors.link = LINK_HINT
  if (Object.keys(errors).length) return NextResponse.json({ response_action: 'errors', errors })

  // Close the form now (Slack waits 3 seconds at most), then post or book.
  after(() =>
    sendReminder(userId, channel, message, event, leadSeconds).catch(async (e) => {
      await dmUser(userId, `:x: Something went wrong, so your reminder wasn't sent or booked: ${e.message}`).catch(() => {})
      await alertBotLog(`/reminder failed: ${e.message}`)
    })
  )
  return empty()
}
