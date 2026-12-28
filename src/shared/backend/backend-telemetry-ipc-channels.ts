/** Telemetry IPC channels forwarded to the desktop backend utility process. */

export const BACKEND_TELEMETRY_IPC_INVOKE_CHANNELS = [
  'telemetry:countOpen',
  'telemetry:assignBrowserExtensionsBanner',
  'telemetry:track',
  'telemetry:setOptIn',
  'telemetry:getConsentState',
  'telemetry:acknowledgeBanner'
] as const

export const BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL =
  'telemetry:mainWindowLoaded' as const

export const BACKEND_TELEMETRY_MAIN_TRACK_CHANNEL = 'telemetry:mainTrack' as const

export const BACKEND_TELEMETRY_PROFILE_OWNER_NOTIFY_CHANNEL = 'telemetry:profileOwner' as const

export const DESKTOP_TELEMETRY_HAS_BROWSER_EXTENSIONS_METHOD =
  'telemetry.hasInstalledBrowserExtensions' as const
