import { NextResponse, after } from 'next/server'
import { verifySlackRequest, canUseReminder } from '@/lib/slackAuth'
import { postText, postRichText, dmUser } from '@/lib/slack'
import { alertBotLog } from '@/lib/botlog'
import { parseEventLink, bookReminder } from '@/lib/eventTracking'
import { readReminderForm } from '@/lib/reminderTime'

// Slack interactivity endpoint (buttons, modal submits). Today it handles one
// thing: the /reminder form submit (callback_id "reminder").

const LINK_HINT = "That isn't a Google Calendar event link. Open the event in Google Calendar and copy the link from your browser's address bar."

const empty = () => new NextResponse(null, { status: 200 })

// No link: post right away. With a link: book it ahead of the event, as early
// as the form's "When to send" says (board #9, #12). richText keeps links and
// formatting (board #14).
async function sendReminder(userId, channel, message, richText, event, leadSeconds) {
  if (event) return bookReminder({ userId, channel, message, richText, leadSeconds, ...event })
  try {
    await (richText ? postRichText(channel, richText) : postText(channel, message))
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

  const { channel, message, richText, link, leadSeconds } = readReminderForm(payload.view.state?.values)

  const errors = {}
  if (!channel) errors.channel = 'Pick a channel.'
  if (!message) errors.message = 'Write a message.'
  const event = link ? parseEventLink(link) : null
  if (link && !event) errors.link = LINK_HINT
  if (Object.keys(errors).length) return NextResponse.json({ response_action: 'errors', errors })

  // Close the form now (Slack waits 3 seconds at most), then post or book.
  after(() =>
    sendReminder(userId, channel, message, richText, event, leadSeconds).catch(async (e) => {
      await dmUser(userId, `:x: Something went wrong, so your reminder wasn't sent or booked: ${e.message}`).catch(() => {})
      await alertBotLog(`/reminder failed: ${e.message}`)
    })
  )
  return empty()
}
