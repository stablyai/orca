import type { GoogleClientView } from '../google/google-client-config'
import type { GoogleSignInStatus, GoogleStatusView } from '../google/google-connect-types'
import type { GoogleDownloadPart, GoogleDownloadReply } from '../google/google-download-types'
import type {
  DocsReadView,
  DocsWriteView,
  DriveDownload,
  DriveListView,
  DriveReadView,
  DriveWriteView,
  SheetsReadView,
  SheetsWriteView
} from '../google/google-files-types'
import type {
  CalendarEventView,
  CalendarListView,
  CalendarsView,
  ContactsFindView,
  GmailAttachment,
  GmailReadView,
  GmailSearchView
} from '../google/google-read-types'
import type {
  CalendarSuggestView,
  CalendarWriteView,
  GmailDraftView,
  GmailModifyView,
  GmailSendView,
  GmailTrashDraftView
} from '../google/google-write-types'

export type GoogleRpcResults = {
  'google.bot.connected': { sent: boolean }
  'google.bot.set': {
    bot: { name: string; google: boolean; accounts?: string[] }
    warning?: string
  }
  'google.calendar.calendars': CalendarsView
  'google.calendar.create': CalendarWriteView
  'google.calendar.delete': CalendarWriteView
  'google.calendar.get': CalendarEventView
  'google.calendar.list': CalendarListView
  'google.calendar.respond': CalendarWriteView
  'google.calendar.suggestTime': CalendarSuggestView
  'google.calendar.update': CalendarWriteView
  'google.client.export': { file: string }
  'google.client.import': { client: GoogleClientView }
  'google.contacts.find': ContactsFindView
  'google.default.set': { defaultAccount: string }
  'google.disconnect': { removed: string; revoked: boolean | null; defaultAccount?: string | null }
  'google.docs.append': DocsWriteView
  'google.docs.comment': DocsWriteView
  'google.docs.create': DocsWriteView
  'google.docs.read': DocsReadView
  'google.docs.replace': DocsWriteView
  'google.drive.download': DriveDownload & GoogleDownloadReply
  'google.drive.list': DriveListView
  'google.drive.mkdir': DriveWriteView
  'google.drive.move': DriveWriteView
  'google.drive.read': DriveReadView
  'google.drive.search': DriveListView
  'google.drive.share': DriveWriteView
  'google.drive.upload': DriveWriteView
  'google.finishSignIn': GoogleSignInStatus
  'google.gmail.attachment': GmailAttachment & GoogleDownloadReply
  'google.gmail.draft': GmailDraftView
  'google.gmail.modify': GmailModifyView
  'google.gmail.read': GmailReadView
  'google.gmail.search': GmailSearchView
  'google.gmail.send': GmailSendView
  'google.gmail.trashDraft': GmailTrashDraftView
  'google.readDownload': GoogleDownloadPart
  'google.sheets.append': SheetsWriteView
  'google.sheets.create': SheetsWriteView
  'google.sheets.read': SheetsReadView
  'google.sheets.upsert': SheetsWriteView
  'google.sheets.write': SheetsWriteView
  'google.signIn.cancel': GoogleSignInStatus
  'google.signIn.start': GoogleSignInStatus
  'google.signIn.wait': GoogleSignInStatus
  'google.status': GoogleStatusView
}
