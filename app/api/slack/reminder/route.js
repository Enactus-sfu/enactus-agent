import { NextResponse } from 'next/server'
import { verifySlackRequest, canUseReminder } from '@/lib/slackAuth'
import { slackApi } from '@/lib/slack'
import { LEAD_OPTIONS, DEFAULT_LEAD_SECONDS } from '@/lib/reminderTime'

// /reminder opens a form (board #1, #12): Channel, Message, optional Calendar
// event link, and how early to send. The submit is handled by
// /api/slack/interactivity.
const REMINDER_CALLBACK_ID = 'reminder'

const leadOption = (o) => ({ text: { type: 'plain_text', text: o.label }, value: String(o.value) })

function reminderModal() {
  return {
    type: 'modal',
    callback_id: REMINDER_CALLBACK_ID,
    title: { type: 'plain_text', text: 'Reminder' },
    submit: { type: 'plain_text', text: 'Send' },
    close: { type: 'plain_text', text: 'Cancel' },
    blocks: [
      {
        type: 'input',
        block_id: 'channel',
        label: { type: 'plain_text', text: 'Channel' },
        element: {
          type: 'conversations_select',
          action_id: 'value',
          default_to_current_conversation: true,
          filter: { include: ['public', 'private'], exclude_bot_users: true },
        },
      },
      {
        type: 'input',
        block_id: 'message',
        label: { type: 'plain_text', text: 'Message' },
        // Rich text keeps links and formatting (board #14).
        element: { type: 'rich_text_input', action_id: 'value' },
      },
      {
        type: 'input',
        block_id: 'link',
        optional: true,
        label: { type: 'plain_text', text: 'Calendar event link' },
        element: { type: 'plain_text_input', action_id: 'value' },
      },
      {
        type: 'input',
        block_id: 'lead',
        label: { type: 'plain_text', text: 'When to send' },
        element: {
          type: 'static_select',
          action_id: 'value',
          options: LEAD_OPTIONS.map(leadOption),
          initial_option: leadOption(LEAD_OPTIONS.find((o) => o.value === DEFAULT_LEAD_SECONDS)),
        },
      },
    ],
  }
}

function ephemeral(text) {
  return NextResponse.json({ response_type: 'ephemeral', text })
}

export async function POST(req) {
  const raw = await req.text()
  if (!verifySlackRequest(raw, req.headers)) {
    return NextResponse.json({ error: 'bad signature' }, { status: 401 })
  }

  const params = new URLSearchParams(raw)
  if (!canUseReminder(params.get('user_id'))) return ephemeral("You're not on the list of people who can use /reminder. Ask Caleb to add you.")

  // trigger_id expires 3 seconds after the command, so open the form first
  // and do nothing slow before it.
  try {
    await slackApi('views.open', { trigger_id: params.get('trigger_id'), view: reminderModal() })
  } catch (e) {
    return ephemeral(`:x: Couldn't open the reminder form: ${e.code || e.message}`)
  }
  return new NextResponse(null, { status: 200 })
}
