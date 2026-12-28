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
