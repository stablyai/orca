/**
 * Wire contract between the extension page preload and main's API host.
 *
 * Pages invoke through ipcMain; extension service workers send the same request payloads over
 * the worker protocol (browser-extension-worker-api.ts). Import-free, so preloads stay small.
 */

/** Extension context → main. Reply: BrowserExtensionInvokeResult. */
export const BROWSER_EXTENSION_INVOKE_CHANNEL = 'browserExtension:invoke'

/** Main → extension context, only for events that context registered. Payload: BrowserExtensionEventPayload. */
export const BROWSER_EXTENSION_EVENT_CHANNEL = 'browserExtension:event'

/** Main → listening frame. The transferred port owns the frame's listener registrations. */
export const BROWSER_EXTENSION_FRAME_LIFETIME_CHANNEL = 'browserExtension:frameLifetime'

/** Extension page → main. Subscribes a frame to active tab ids and returns the current ids. */
export const BROWSER_EXTENSION_ACTIVE_TABS_CHANNEL = 'browserExtension:activeTabs'

/** Internal event carrying a session's active live tab ids; never exposed on `chrome`. */
export const BROWSER_EXTENSION_ACTIVE_TABS_NAMESPACE = 'orcaActiveTabs'
export const BROWSER_EXTENSION_ACTIVE_TABS_EVENT = 'onChanged'

/** Exact origin only: a prefix match would hand install rights to look-alike hosts. */
export const CHROME_WEB_STORE_ORIGIN = 'https://chromewebstore.google.com'

/** Store page → main. Payload: { method, args }; reply: ChromeWebStoreReply. */
export const BROWSER_EXTENSION_WEB_STORE_CHANNEL = 'browserExtension:webStore'
/** Main → store page top frame. Payload: { event, args } for management.onInstalled/onUninstalled. */
export const BROWSER_EXTENSION_WEB_STORE_EVENT_CHANNEL = 'browserExtension:webStoreEvent'

/** First id of a discarded tab: far past webContents ids (they count up from 1), still a 32-bit int like Chrome's tab ids. */
export const FIRST_DISCARDED_BROWSER_TAB_ID = 1_000_000_000

export type BrowserExtensionInvokeResult =
  | { ok: true; value: unknown }
  | { ok: false; error: string }

export type BrowserExtensionEventPayload = {
  namespace: string
  event: string
  args: unknown[]
}
