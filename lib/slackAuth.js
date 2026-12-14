import crypto from 'crypto'

// Checks that a request really came from Slack: HMAC-SHA256 over the raw body
// with SLACK_SIGNING_SECRET, and a timestamp no older than 5 minutes.
// Fails closed: no secret set = every request is refused.
export function verifySlackRequest(rawBody, headers) {
  const secret = process.env.SLACK_SIGNING_SECRET
  if (!secret) return false
  const ts = headers.get('x-slack-request-timestamp')
  const sig = headers.get('x-slack-signature')
  if (!ts || !sig) return false
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false
  const mine = 'v0=' + crypto.createHmac('sha256', secret).update(`v0:${ts}:${rawBody}`).digest('hex')
  const a = Buffer.from(mine)
  const b = Buffer.from(sig)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

// Slack user ids allowed to use /reminder: REMINDER_USER_IDS, comma-separated
// (e.g. "U0B5CMFR6MA,U0123ABCD"). Unset or empty = nobody, so it refuses everyone.
export function reminderUserIds() {
  return (process.env.REMINDER_USER_IDS || '').split(',').map((s) => s.trim()).filter(Boolean)
}

export function canUseReminder(userId) {
  return Boolean(userId && reminderUserIds().includes(userId))
}
