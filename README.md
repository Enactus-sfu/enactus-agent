This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://github.com/vercel/next.js/tree/canary/packages/create-next-app).

## /reminder (Slack)

Type `/reminder` in Slack and a form opens with three fields: **Channel**, **Message**, and an optional **Calendar event link**. Only the people listed in `REMINDER_USER_IDS` can use it.

- **No link:** the Enactus Agent posts your message in that channel right away.
- **With a link:** nothing posts yet. The agent reads the event and books your message to post in that channel one day before the event starts (for an all-day event, 9:00am Vancouver time the day before). If the event is less than a day away, it posts in about a minute. It DMs you "Booked for <time> in #channel". Slack can only book up to 120 days ahead, so an event further out (or one that already started) isn't booked, and the DM says why.

Once a day (around 9am Vancouver time) the agent checks each booked event. If the start time moved, it moves your message to one day before the new time (unless it has already posted) and DMs you the old and new values. If the title or place changed, it DMs you that too. If the event is deleted or cancelled, it cancels the booked message and DMs you once. After the event starts, it stops checking.

The event can be on any Google calendar, as long as that calendar is shared with the bot. If the agent can't read it, it DMs you the bot's address: in Google Calendar, open the calendar's settings, share it with that address and pick **See all event details**. If the bot isn't in the channel you picked, it DMs you instead of posting.

### One-time setup

1. In Vercel, add two environment variables, then redeploy:
   - `SLACK_SIGNING_SECRET`: from the Slack app's **Basic Information** page, under **Signing Secret**. Without it, Slack requests are refused.
   - `REMINDER_USER_IDS`: the Slack member IDs of everyone allowed to use `/reminder`, separated by commas, e.g. `U0B5CMFR6MA,U0123ABCD` (in Slack, open someone's profile, click the three dots, then **Copy member ID**). Without it, nobody can use `/reminder`.
2. In the Enactus Agent Slack app (api.slack.com/apps):
   - **Slash Commands** → **Create New Command**: command `/reminder`, request URL `https://enactus-agent.vercel.app/api/slack/reminder`.
   - **Interactivity & Shortcuts** → turn it on, request URL `https://enactus-agent.vercel.app/api/slack/interactivity`.
   - **OAuth & Permissions** → check the bot has these scopes: `chat:write`, `commands`, `im:write`, `channels:read`.
   - If you added any scope, click **Reinstall to Workspace**.
3. Invite the bot to any channel you want reminders in: `/invite @Enactus Agent`.

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.js`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
