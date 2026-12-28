import {
  BROWSER_AUDIO_MUTE_RUNTIME_CAPABILITY,
  BROWSER_CERTIFICATE_TRUST_RUNTIME_CAPABILITY,
  BROWSER_COPY_SELECTION_RUNTIME_CAPABILITY,
  BROWSER_DROP_FILES_RUNTIME_CAPABILITY,
  BROWSER_FIND_IN_PAGE_RUNTIME_CAPABILITY,
  BROWSER_GRAB_NAVIGATE_RUNTIME_CAPABILITY,
  BROWSER_GRAB_RUNTIME_CAPABILITY,
  BROWSER_MOBILE_STOP_RUNTIME_CAPABILITY,
  BROWSER_PAGE_PROMPTS_RUNTIME_CAPABILITY,
  BROWSER_PAGE_ZOOM_RUNTIME_CAPABILITY,
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
  BROWSER_SITE_DISPLAY_RUNTIME_CAPABILITY,
  BROWSER_SITE_FIT_WIDTH_RUNTIME_CAPABILITY,
  BROWSER_STOP_HARD_RELOAD_RUNTIME_CAPABILITY
} from './browser-runtime-capabilities'

/** Certificate proceed and the page controls belong to whichever process hosts the page, renderer or offscreen. */
export const PAGE_HOSTING_RUNTIME_CAPABILITIES = [
  BROWSER_CERTIFICATE_TRUST_RUNTIME_CAPABILITY,
  BROWSER_PAGE_ZOOM_RUNTIME_CAPABILITY,
  BROWSER_SITE_DISPLAY_RUNTIME_CAPABILITY,
  BROWSER_SITE_FIT_WIDTH_RUNTIME_CAPABILITY,
  BROWSER_STOP_HARD_RELOAD_RUNTIME_CAPABILITY,
  BROWSER_FIND_IN_PAGE_RUNTIME_CAPABILITY,
  BROWSER_MOBILE_STOP_RUNTIME_CAPABILITY,
  BROWSER_COPY_SELECTION_RUNTIME_CAPABILITY,
  BROWSER_GRAB_RUNTIME_CAPABILITY,
  BROWSER_GRAB_NAVIGATE_RUNTIME_CAPABILITY,
  BROWSER_AUDIO_MUTE_RUNTIME_CAPABILITY,
  BROWSER_DROP_FILES_RUNTIME_CAPABILITY,
  BROWSER_PAGE_PROMPTS_RUNTIME_CAPABILITY
] as const

/** Not offered for a WSL host's pages a desktop renders. A prompt answer names no page, so it goes
 *  to the host, which never raised the prompt. Dropped files are staged in the WSL host as Linux
 *  paths the rendering desktop can't open. */
export const RELAYED_HOST_UNSERVED_PAGE_CAPABILITIES: ReadonlySet<string> = new Set([
  BROWSER_PAGE_PROMPTS_RUNTIME_CAPABILITY,
  BROWSER_DROP_FILES_RUNTIME_CAPABILITY
])

/** A host's status as read through a desktop that renders its pages: that desktop serves their
 *  screencast and page controls itself (hosted-browser-page-route), which a WSL host can't. */
export function withRelayedHostedPageCapabilities<T>(
  capabilities: readonly T[]
): (T | string)[] | null {
  const advertised = new Set<unknown>(capabilities)
  const missing = [
    BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
    ...PAGE_HOSTING_RUNTIME_CAPABILITIES
  ].filter(
    (capability) =>
      !advertised.has(capability) && !RELAYED_HOST_UNSERVED_PAGE_CAPABILITIES.has(capability)
  )
  return missing.length > 0 ? [...capabilities, ...missing] : null
}
