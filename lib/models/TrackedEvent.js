import mongoose from 'mongoose'

// A team-calendar event Caleb asked to follow (the link field of /reminder).
// The daily check re-reads it and DMs Caleb when a saved detail changes.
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
    lastCheckedAt: { type: Date },
  },
  { timestamps: true }
)

export default mongoose.models.TrackedEvent || mongoose.model('TrackedEvent', TrackedEventSchema)
