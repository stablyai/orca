// What the Google read commands return over RPC; the CLI prints them, fencing every third-party text.

export type GmailThreadSummary = {
  ref: string
  subject: string
  /** The latest message's sender. */
  from: string
  at: number
  snippet: string
  messages: number
  unread: boolean
}

export type GmailSearchView = {
  account: string
  /** Gmail's own "about N" estimate. */
  estimate?: number
  nextPageToken?: string
  /** The query named neither Spam, Trash nor in:anywhere, so Gmail didn't look there. */
  spamAndTrashLeftOut?: boolean
  threads: GmailThreadSummary[]
}

export type GmailAttachment = { ref: string; name: string; type?: string; size?: number }

/** How Gmail confirmed the From address's domain. */
export type GmailSenderCheck = { by: 'dmarc' | 'dkim'; domain: string }

export type GmailMessageView = {
  ref: string
  /** Null when Gmail's checks did not confirm the sender; absent on your own mail and from an older host. */
  senderCheck?: GmailSenderCheck | null
  /** Not sent yet. `draftRef` is what draft and send take; missing when Orca couldn't find it. */
  draft?: boolean
  draftRef?: string
  draftInTrash?: boolean
  from: string
  to: string
  cc?: string
  at: number
  body: string
  /** Set when only part of this body is on the page: its character range and length. */
  part?: { from: number; to: number; of: number }
  attachments: GmailAttachment[]
}

/** `plain` is the long-standing default: the plain part, else the HTML part as text. */
export const GMAIL_BODY_FORMATS = ['plain', 'html-text', 'html'] as const
export type GmailBodyFormat = (typeof GMAIL_BODY_FORMATS)[number]

export type GmailReadView = {
  account: string
  ref: string
  subject: string
  /** Echoed when not plain, so the CLI can tell an older host that ignored it. */
  format?: Exclude<GmailBodyFormat, 'plain'>
  messages: GmailMessageView[]
  /** Pass back as `--offset` to continue; an empty message reserves one position in this cursor. */
  nextOffset?: number
}

export type CalendarAttendee = {
  email: string
  name?: string
  response: 'accepted' | 'declined' | 'tentative' | 'needsAction'
  organizer?: boolean
  self?: boolean
}

export type CalendarEventSummary = {
  ref: string
  title: string
  /** RFC 3339, or a date for an all-day event. */
  start: string
  end: string
  allDay: boolean
  location?: string
  meetUrl?: string
  attendees: CalendarAttendee[]
  /** The event is a repeating series or one of its occurrences. */
  recurring: boolean
  status?: string
}

export type CalendarListView = {
  account: string
  /** Epoch ms and the calendar's own time zone, so every answer starts from "Now". */
  now: number
  timeZone: string
  calendar: { id: string; name: string }
  from: string
  to: string
  events: CalendarEventSummary[]
  nextPageToken?: string
}

export type CalendarEventView = Omit<
  CalendarListView,
  'events' | 'from' | 'to' | 'nextPageToken'
> & {
  event: CalendarEventSummary & {
    description?: string
    organizer?: string
    htmlLink?: string
  }
}

export type CalendarsView = {
  account: string
  now: number
  timeZone: string
  calendars: { id: string; name: string; primary: boolean; access: string }[]
}

export type ContactSource = 'contacts' | 'other' | 'directory'

export type ContactsFindView = {
  account: string
  query: string
  people: { name: string; emails: string[]; source: ContactSource; title?: string }[]
  /** Sources Google wouldn't search, and why (a personal account has no directory). */
  skipped: { source: ContactSource; reason: string }[]
}
