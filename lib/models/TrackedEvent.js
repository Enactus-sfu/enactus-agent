import mongoose from 'mongoose'

const ReminderSchema = new mongoose.Schema(
  {
    channel: { type: String, required: true },
    text: { type: String, required: true }, // as booked (mentions resolved); the fallback text when richText is set
    richText: { type: mongoose.Schema.Types.Mixed }, // the rich_text block as booked (board #14); none on older reminders
    scheduledMessageId: { type: String, required: true },
    postAt: { type: Number, required: true }, // unix seconds
    leadSeconds: { type: Number, default: 86400 }, // how long before the event start it posts (board #12)
    createdBy: { type: String, required: true }, // Slack user id
  },
  { timestamps: true }
)

// A calendar event someone asked to follow (the link field of /reminder).
// The daily check re-reads it and DMs everyone in `watchers` when a saved detail changes.
// start/end are stored as Google gives them: a dateTime (ISO) or an all-day date.
const TrackedEventSchema = new mongoose.Schema(
  {
    eventId: { type: String, required: true, unique: true },
    calendarId: { type: String },
    title: { type: String, default: '' },
    start: { type: String, default: '' },
    end: { type: String, default: '' },
    location: { type: String, default: '' },
    htmlLink: { type: String },
    watchers: { type: [String], default: [] }, // Slack user ids who added this event
    // Messages booked with chat.scheduleMessage to post ahead of the event
    // start (board #9, #12). One event can have several.
    reminders: { type: [ReminderSchema], default: [] },
    lastCheckedAt: { type: Date },
  },
  { timestamps: true }
)

export default mongoose.models.TrackedEvent || mongoose.model('TrackedEvent', TrackedEventSchema)
