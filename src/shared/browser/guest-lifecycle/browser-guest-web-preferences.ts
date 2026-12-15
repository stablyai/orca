export const TOPO_BROWSER_GUEST_WEB_PREFERENCES = {
  disableHtmlFullscreenWindowResize: true
} as const

export const TOPO_BROWSER_GUEST_WEB_PREFERENCES_ATTRIBUTE = 'disableHtmlFullscreenWindowResize=true'

/** Use opaque white for blank pages under any desktop theme and screencast; transparent JPEG frames encode black. */
<<<<<<< HEAD
export const TOPO_BROWSER_PAGE_GUEST_WEB_PREFERENCES_ATTRIBUTE = `${TOPO_BROWSER_GUEST_WEB_PREFERENCES_ATTRIBUTE},transparent=false`
=======
export const ORCA_BROWSER_PAGE_GUEST_WEB_PREFERENCES_ATTRIBUTE = `${ORCA_BROWSER_GUEST_WEB_PREFERENCES_ATTRIBUTE},transparent=false`

// Why: Blink resolves rel=dns-prefetch on the system resolver, past the session's proxy and webRequest.
export const DNS_PREFETCH_DISABLED_ARGUMENT = '--blink-settings=dnsPrefetchingEnabled=false'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
