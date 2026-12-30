import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const accountId = lazyZodSchema(() =>
  z.string().regex(/^google:[A-Za-z0-9_-]{32,128}$/, 'invalid Google account reference')
)
const reference = lazyZodSchema(() => z.string().min(1).max(2048))
const date = lazyZodSchema(() =>
  z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must use YYYY-MM-DD')
)
const dateTime = lazyZodSchema(() => z.string().datetime({ offset: true }).max(64))
const text = lazyZodSchema(() => z.string().max(16_384))
const short = lazyZodSchema(() => z.string().max(1_024))
const addresses = lazyZodSchema(() =>
  z.array(z.string().trim().min(1).max(512)).max(100).default([])
)

export const pluginGoogleAccountIdSchema = lazyZodSchema(() => accountId)
export const pluginGoogleReferenceSchema = lazyZodSchema(() => reference)

export const pluginGoogleAccountsListParams = lazyZodSchema(() => z.strictObject({}))
export const pluginGoogleAccountSchema = lazyZodSchema(() =>
  z.object({
    id: accountId,
    email: z.string().email().max(1_024),
    services: z.array(z.enum(['gmail', 'calendar', 'drive', 'docs', 'sheets', 'contacts'])).max(6),
    status: z.enum(['connected', 'needs_reauth']),
    isDefault: z.boolean()
  })
)
export const pluginGoogleAccountsListResult = lazyZodSchema(() =>
  z.object({ accounts: z.array(pluginGoogleAccountSchema).max(50) })
)

export const pluginGoogleGmailSearchParams = lazyZodSchema(() =>
  z.strictObject({
    accountId,
    query: z.string().max(4_096).optional(),
    label: z.string().max(256).optional(),
    maxResults: z.number().int().min(1).max(20).optional(),
    pageToken: z.string().max(4_096).optional()
  })
)
export const pluginGoogleGmailMessageSummary = lazyZodSchema(() =>
  z.object({
    id: reference,
    threadId: reference,
    from: short,
    to: short,
    subject: short,
    date: z.number().finite().nonnegative(),
    snippet: z.string().max(2_000),
    labels: z.array(z.string().max(256)).max(100),
    hasAttachments: z.boolean()
  })
)
export const pluginGoogleGmailSearchResult = lazyZodSchema(() =>
  z.object({
    messages: z.array(pluginGoogleGmailMessageSummary).max(20),
    nextPageToken: z.string().max(4_096).optional()
  })
)

export const pluginGoogleGmailGetParams = lazyZodSchema(() =>
  z.strictObject({ accountId, messageId: reference })
)
export const pluginGoogleAttachmentSchema = lazyZodSchema(() =>
  z.object({
    id: reference,
    name: z.string().max(512),
    mimeType: z.string().max(256).optional(),
    size: z.number().int().nonnegative().optional()
  })
)
export const pluginGoogleGmailGetResult = lazyZodSchema(() =>
  z.object({
    id: reference,
    threadId: reference,
    headers: z.strictObject({ from: short, to: short, cc: short, subject: short, date: short }),
    text,
    attachments: z.array(pluginGoogleAttachmentSchema).max(100)
  })
)
export const pluginGoogleGmailAttachmentParams = lazyZodSchema(() =>
  z.strictObject({ accountId, messageId: reference, attachmentId: reference })
)
export const pluginGoogleGmailAttachmentResult = lazyZodSchema(() =>
  z.object({
    name: z.string().max(512),
    mimeType: z.string().max(256).optional(),
    size: z.number().int().nonnegative(),
    text: text.optional()
  })
)

export const pluginGoogleGmailCreateDraftParams = lazyZodSchema(() =>
  z
    .strictObject({
      accountId,
      to: addresses,
      cc: addresses,
      bcc: addresses,
      subject: z.string().max(998).optional(),
      body: text.optional(),
      replyTo: reference.optional()
    })
    .superRefine((value, ctx) => {
      if (!value.to.length && !value.cc.length && !value.bcc.length) {
        ctx.addIssue({ code: 'custom', path: ['to'], message: 'give at least one recipient' })
      }
    })
)
export const pluginGoogleGmailUpdateDraftParams = lazyZodSchema(() =>
  z.strictObject({
    accountId,
    draftId: reference,
    to: addresses,
    cc: addresses,
    bcc: addresses,
    subject: z.string().max(998).optional(),
    body: text.optional()
  })
)
export const pluginGoogleGmailDraftResult = lazyZodSchema(() =>
  z.object({ draftId: reference, messageId: reference })
)
export const pluginGoogleGmailDeleteDraftParams = lazyZodSchema(() =>
  z.strictObject({ accountId, draftId: reference })
)
export const pluginGoogleGmailDeleteDraftResult = lazyZodSchema(() =>
  z.strictObject({ deleted: z.literal(true) })
)

export const pluginGoogleCalendarListParams = lazyZodSchema(() => z.strictObject({ accountId }))
export const pluginGoogleCalendarSchema = lazyZodSchema(() =>
  z.object({
    id: short,
    name: short,
    timeZone: z.string().max(128),
    primary: z.boolean(),
    accessRole: z.string().max(128)
  })
)
export const pluginGoogleCalendarListResult = lazyZodSchema(() =>
  z.object({ calendars: z.array(pluginGoogleCalendarSchema).max(200) })
)
export const pluginGoogleCalendarEventsParams = lazyZodSchema(() =>
  z.strictObject({
    accountId,
    calendarId: short,
    timeMin: dateTime,
    timeMax: dateTime,
    query: z.string().max(1_024).optional(),
    pageToken: z.string().max(4_096).optional()
  })
)
export const pluginGoogleAttendeeSchema = lazyZodSchema(() =>
  z.object({
    email: z.string().email().max(1_024),
    displayName: z.string().max(512).optional(),
    responseStatus: z.enum(['accepted', 'declined', 'tentative', 'needsAction']),
    organizer: z.boolean().optional(),
    self: z.boolean().optional()
  })
)
export const pluginGoogleEventSchema = lazyZodSchema(() =>
  z.object({
    id: reference,
    etag: z.string().max(512).optional(),
    summary: z.string().max(1_024).optional(),
    start: z.string().max(128),
    end: z.string().max(128),
    attendees: z.array(pluginGoogleAttendeeSchema).max(200),
    status: z.string().max(64).optional(),
    recurrence: z.array(z.string().max(4_096)).max(20).optional()
  })
)
export const pluginGoogleCalendarEventsResult = lazyZodSchema(() =>
  z.object({
    events: z.array(pluginGoogleEventSchema).max(20),
    nextPageToken: z.string().max(4_096).optional()
  })
)
export const pluginGoogleCalendarEventParams = lazyZodSchema(() =>
  z.strictObject({ accountId, calendarId: short, eventId: reference })
)
export const pluginGoogleCalendarEventResult = lazyZodSchema(() =>
  z.object({
    event: pluginGoogleEventSchema,
    description: z.string().max(16_000).optional(),
    organizer: z.string().max(1_024).optional()
  })
)
export const pluginGoogleCalendarFreeBusyParams = lazyZodSchema(() =>
  z.strictObject({
    accountId,
    calendarIds: z.array(short).min(1).max(50),
    timeMin: dateTime,
    timeMax: dateTime
  })
)
export const pluginGoogleCalendarFreeBusyResult = lazyZodSchema(() =>
  z.object({
    calendars: z
      .array(
        z.object({
          calendarId: short,
          busy: z.array(z.object({ start: dateTime, end: dateTime })).max(200)
        })
      )
      .max(50)
  })
)

export const pluginGoogleCalendarCreateEventParams = lazyZodSchema(() =>
  z.strictObject({
    accountId,
    calendarId: short,
    summary: z.string().min(1).max(1_024),
    start: z.union([date, dateTime]),
    end: z.union([date, dateTime]).optional(),
    description: text.optional(),
    location: short.optional(),
    attendees: addresses,
    allDay: z.boolean().optional(),
    recurrence: z.array(z.string().max(4_096)).max(20).optional(),
    notify: z.boolean().optional()
  })
)
export const pluginGoogleCalendarUpdateEventParams = lazyZodSchema(() =>
  z.strictObject({
    accountId,
    calendarId: short,
    eventId: reference,
    summary: z.string().min(1).max(1_024).optional(),
    start: z.union([date, dateTime]).optional(),
    end: z.union([date, dateTime]).optional(),
    description: text.optional(),
    location: short.optional(),
    attendees: addresses.optional(),
    allDay: z.boolean().optional(),
    notify: z.boolean().optional()
  })
)
export const pluginGoogleCalendarDeleteEventParams = lazyZodSchema(() =>
  z.strictObject({
    accountId,
    calendarId: short,
    eventId: reference,
    notify: z.boolean().optional()
  })
)
export const pluginGoogleCalendarRespondEventParams = lazyZodSchema(() =>
  z.strictObject({
    accountId,
    calendarId: short,
    eventId: reference,
    response: z.enum(['accepted', 'declined', 'tentative'])
  })
)
export const pluginGoogleCalendarMutationResult = lazyZodSchema(() =>
  z.union([
    z.object({ ok: z.literal(true), event: pluginGoogleEventSchema }),
    z.object({ ok: z.literal(false), reason: z.literal('not_confirmed') })
  ])
)
