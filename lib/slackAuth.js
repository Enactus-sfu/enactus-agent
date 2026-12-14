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

// Caleb's Slack user id (OWNER_SLACK_ID). Unset = nobody is the owner, so
// owner-only commands refuse everyone.
export function isOwner(userId) {
  const owner = process.env.OWNER_SLACK_ID
  return Boolean(owner && userId && userId === owner)
}
