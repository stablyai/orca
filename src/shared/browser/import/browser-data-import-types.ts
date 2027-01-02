import type {
  BrowserCookieImportFailure,
  BrowserCookieImportFailureParams
} from '../cookies/browser-cookie-import-failure-copy'
import type {
  BrowserCookieImportSummary,
  BrowserHistoryEntry
} from '../workspaces/browser-workspace-types'
import type { GoogleCookieClearLocalReceipt } from '../cookies/browser-google-cookie-clear'

export type BrowserImportCategory = 'passwords' | 'cookies' | 'history' | 'extensions'

export type BrowserDataImportSelection = Record<BrowserImportCategory, boolean>

export type BrowserImportProfile = {
  name: string
  directory: string
  /** Display-only folder name when directory is an opaque Firefox ID. */
  directoryLabel?: string
  account?: string
  /** Local desktop discovery reports which files are present per profile. */
  available?: BrowserDataImportSelection
}

/** The selected path is for display. Only the opaque ID can be used to import. */
export type BrowserImportFolderProfile = {
  id: string
  name: string
  directoryLabel: string
  format: 'chromium' | 'firefox' | 'safari'
}

export type BrowserImportFolderChoice =
  | {
      status: 'selected'
      path: string
      browserLabel: string
      profiles: BrowserImportFolderProfile[]
    }
  | { status: 'canceled' | 'unrecognized' | 'unreadable' | 'too-many' | 'invalid-path' | 'address' }

type BrowserImportExtension = { id: string; name: string }

export type BrowserImportPreview = {
  passwordCount?: number
  siteCount?: number
  historyCount?: number
  extensions?: BrowserImportExtension[]
  needsExtensionNames?: boolean
}

export type BrowserImportFolderPreview = {
  historyCount: number
  extensions: BrowserImportExtension[]
  /** The checklist can be shown while the worker finishes another profile. */
  pendingHistory?: boolean
  issue?:
    | 'empty'
    | 'locked'
    | 'unreadable'
    | 'expired'
    | 'extensions-off'
    | 'too-many-extensions'
    | 'history-too-large'
}

export type BrowserImportFolderCounts = Pick<
  BrowserImportFolderPreview,
  'historyCount' | 'issue'
> & {
  extensionCount: number
}

export type BrowserImportFileKind = 'passwords' | 'cookies'
export type BrowserImportFile = {
  id: string
  name: string
  kind: BrowserImportFileKind
  count: number
}

export type BrowserImportFileChoice = (
  | { status: 'selected'; file: BrowserImportFile }
  | { status: 'canceled' | 'invalid' | 'unavailable' | 'too-large' | 'unreadable'; name?: string }
) & { passwordsUnavailable?: boolean }

export type BrowserImportSourcesApi = {
  canOfferPasswordFile: (profileId: string) => Promise<boolean>
  chooseFolder: (
    profileId: string,
    path?: string,
    requestId?: string
  ) => Promise<BrowserImportFolderChoice>
  previewFolderCounts: (id: string) => Promise<BrowserImportFolderCounts>
  previewFolder: (id: string, mode?: 'allow-pending') => Promise<BrowserImportFolderPreview>
  previewBrowser: (
    family: string,
    directory: string,
    mode?: 'extensionNames',
    requestId?: string
  ) => Promise<BrowserImportPreview>
  chooseFile: (
    profileId: string,
    kinds: BrowserImportFileKind[]
  ) => Promise<BrowserImportFileChoice>
  release: (id: string) => Promise<void>
  stop: (runId: string) => Promise<void>
}

export type BrowserImportCategoryStatus = 'success' | 'warning' | 'error'

export type BrowserCookiesImportCategoryResult = {
  status: BrowserImportCategoryStatus
  importedCookies: number
  skippedCookies: number
  writeRejectedCookies?: number
  summary?: BrowserCookieImportSummary
  reasonCode?: string
  reasonParams?: BrowserCookieImportFailureParams
  reasonDetail?: string
  error?: string
  warning?: string
  googleCookieClearTarget?: GoogleCookieClearLocalReceipt
}

export type BrowserPasswordsImportCategoryResult = {
  status: BrowserImportCategoryStatus
  imported: number
  duplicates: number
  conflicts: number
  invalid: number
  undecryptable: number
  error?: string
  warning?: string
}

export type BrowserHistoryImportCategoryResult = {
  status: BrowserImportCategoryStatus
  importedCount: number
  skippedCount: number
  entries?: BrowserHistoryEntry[]
  error?: string
}

type BrowserExtensionImportSkippedItem = {
  id: string
  name: string
  reason: string
}

export type BrowserExtensionsImportCategoryResult = {
  status: BrowserImportCategoryStatus
  installedCount: number
  alreadyInstalledCount: number
  installedNames: string[]
  skippedItems: BrowserExtensionImportSkippedItem[]
  error?: string
}

export type BrowserDataImportCategoryResults = {
  passwords?: BrowserPasswordsImportCategoryResult
  cookies?: BrowserCookiesImportCategoryResult
  history?: BrowserHistoryImportCategoryResult
  extensions?: BrowserExtensionsImportCategoryResult
}

export type BrowserDataImportRequest = {
  profileId: string
  browserFamily: string
  browserProfile?: string
  categories: BrowserDataImportSelection
  runId?: string
  /** Separate steps of the same installed-browser import share one resolved profile. */
  sourceStep?: 'first' | 'next' | 'last'
  extensionIds?: string[]
  sshTargetId?: string
  /** Registrable domains to import cookies for; omitted imports every site. */
  sites?: string[]
}

export type BrowserDataImportResult =
  | {
      ok: true
      browserFamily: string
      browserLabel: string
      profileLabel?: string
      categories: BrowserDataImportCategoryResults
    }
  | BrowserCookieImportFailure
