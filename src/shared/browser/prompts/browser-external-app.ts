import { DOC_PREVIEW_SCHEME } from '../../document-preview/doc-preview-scheme'
import { BROWSER_EXTENSION_API_SCHEME } from '../extensions/browser-extension-worker-api'

/** A page in the built-in browser wants to hand a link to another app (Okta Verify, Zoom, mail). */
export type BrowserExternalAppPrompt = {
  /** The OS handler's display name; null when unknown, e.g. on Linux. */
  appName: string | null
  /** Link scheme without the colon, e.g. `zoommtg`. */
  scheme: string
  /** Origin of the asking page; null for opaque or unparseable pages. */
  origin: string | null
  /** The site an "Always allow" answer is saved for; null offers no checkbox. */
  rememberSite: string | null
  /** Set for a streamed server page: the viewer opens the link on its own computer. */
  url?: string
  /** Set for a terminal hyperlink: its full target, shown because the link text can differ. */
  terminalLink?: string
}

/** `always` also lets the site open this scheme without asking next time. */
export type BrowserExternalAppAnswer = true | 'always'

// Deny web/internal schemes and Chrome's kDeniedSchemes (scripts, shell folders, shares).
export const NEVER_EXTERNAL_APP_PROTOCOLS: ReadonlySet<string> = new Set([
  'about:',
  'afp:',
  'blob:',
  'chrome:',
  // Why: extension pages and Orca's extension API are browser-internal, as in Chrome.
  'chrome-extension:',
  `${BROWSER_EXTENSION_API_SCHEME}:`,
  'data:',
  'devtools:',
  'disk:',
  'disks:',
  'file:',
  'filesystem:',
  'hcp:',
  'http:',
  'https:',
  'ie.http:',
  'javascript:',
  'ms-help:',
  'nntp:',
  'res:',
  'shell:',
  'vbscript:',
  'view-source:',
  'vnd.ms.radio:',
  `${DOC_PREVIEW_SCHEME}:`
])
