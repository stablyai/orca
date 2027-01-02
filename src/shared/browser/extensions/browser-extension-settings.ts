export type BrowserExtensionGlobalSettings = {
  /** Chrome extensions in local browser profiles; switching it applies immediately. */
  browserExtensionsEnabled?: boolean
  /** Shows developer-mode status and guidance in Browser Extensions settings. Does not grant user script or local file permissions. */
  browserExtensionsDeveloperMode?: boolean
}
