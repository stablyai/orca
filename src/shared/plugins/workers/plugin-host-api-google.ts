import * as google from './plugin-host-google-schemas'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

const googleMethod = (
  entry: Omit<Parameters<typeof spec>[0], 'since' | 'scope' | 'surfaces'>
): ReturnType<typeof spec> =>
  spec({ ...entry, since: 12, scope: 'google-account', surfaces: WORKER_ONLY })

/** Host API 1.12: the Google accounts Orca owns, available to full-access workers only. */
export const PLUGIN_GOOGLE_API = {
  'google.accounts.list': googleMethod({
    summary:
      'Connected Google accounts available to this host, identified by opaque host references. Never includes credentials.',
    capability: 'google:accounts',
    mutation: false,
    params: google.pluginGoogleAccountsListParams,
    result: google.pluginGoogleAccountsListResult
  }),
  'google.gmail.search': googleMethod({
    summary: 'Searches Gmail in one connected account and returns bounded message summaries.',
    capability: 'google:gmail:read',
    mutation: false,
    params: google.pluginGoogleGmailSearchParams,
    result: google.pluginGoogleGmailSearchResult
  }),
  'google.gmail.get': googleMethod({
    summary:
      'Reads one Gmail message as bounded plain text with attachment metadata, never raw MIME.',
    capability: 'google:gmail:read',
    mutation: false,
    params: google.pluginGoogleGmailGetParams,
    result: google.pluginGoogleGmailGetResult
  }),
  'google.gmail.getAttachment': googleMethod({
    summary: 'Reads bounded attachment metadata and plain text when the attachment is textual.',
    capability: 'google:gmail:read',
    mutation: false,
    params: google.pluginGoogleGmailAttachmentParams,
    result: google.pluginGoogleGmailAttachmentResult
  }),
  'google.gmail.createDraft': googleMethod({
    summary: 'Creates a Gmail draft in one connected account. It never sends the message.',
    capability: 'google:gmail:draft',
    mutation: true,
    params: google.pluginGoogleGmailCreateDraftParams,
    result: google.pluginGoogleGmailDraftResult
  }),
  'google.gmail.updateDraft': googleMethod({
    summary: 'Updates a Gmail draft in one connected account. It never sends the message.',
    capability: 'google:gmail:draft',
    mutation: true,
    params: google.pluginGoogleGmailUpdateDraftParams,
    result: google.pluginGoogleGmailDraftResult
  }),
  'google.gmail.deleteDraft': googleMethod({
    summary: 'Deletes a Gmail draft in one connected account. It never sends the message.',
    capability: 'google:gmail:draft',
    mutation: true,
    params: google.pluginGoogleGmailDeleteDraftParams,
    result: google.pluginGoogleGmailDeleteDraftResult
  }),
  'google.calendar.list': googleMethod({
    summary: 'Lists the calendars in one connected Google account.',
    capability: 'google:calendar:read',
    mutation: false,
    params: google.pluginGoogleCalendarListParams,
    result: google.pluginGoogleCalendarListResult
  }),
  'google.calendar.listEvents': googleMethod({
    summary: 'Lists bounded event summaries in a calendar between two times.',
    capability: 'google:calendar:read',
    mutation: false,
    params: google.pluginGoogleCalendarEventsParams,
    result: google.pluginGoogleCalendarEventsResult
  }),
  'google.calendar.getEvent': googleMethod({
    summary: 'Reads one event from a calendar in one connected Google account.',
    capability: 'google:calendar:read',
    mutation: false,
    params: google.pluginGoogleCalendarEventParams,
    result: google.pluginGoogleCalendarEventResult
  }),
  'google.calendar.freeBusy': googleMethod({
    summary: 'Reads busy intervals for selected calendars between two times.',
    capability: 'google:calendar:read',
    mutation: false,
    params: google.pluginGoogleCalendarFreeBusyParams,
    result: google.pluginGoogleCalendarFreeBusyResult
  }),
  'google.calendar.createEvent': googleMethod({
    summary:
      'Creates a calendar event after Orca shows the account, calendar and event and the person confirms it.',
    capability: 'google:calendar:write',
    mutation: true,
    params: google.pluginGoogleCalendarCreateEventParams,
    result: google.pluginGoogleCalendarMutationResult
  }),
  'google.calendar.updateEvent': googleMethod({
    summary:
      'Updates a calendar event after Orca shows the account, calendar and event and the person confirms it.',
    capability: 'google:calendar:write',
    mutation: true,
    params: google.pluginGoogleCalendarUpdateEventParams,
    result: google.pluginGoogleCalendarMutationResult
  }),
  'google.calendar.deleteEvent': googleMethod({
    summary:
      'Deletes a calendar event after Orca shows the account, calendar and event and the person confirms it.',
    capability: 'google:calendar:write',
    mutation: true,
    params: google.pluginGoogleCalendarDeleteEventParams,
    result: google.pluginGoogleCalendarMutationResult
  }),
  'google.calendar.respondEvent': googleMethod({
    summary:
      'Answers a calendar invitation after Orca shows the account, calendar and event and the person confirms it.',
    capability: 'google:calendar:write',
    mutation: true,
    params: google.pluginGoogleCalendarRespondEventParams,
    result: google.pluginGoogleCalendarMutationResult
  })
} as const
