// The host lets a phone list and open plugin panels whose manifest set `mobile: true`.
// An older host doesn't advertise it, so the phone hides Plugins there.
export const PLUGIN_MOBILE_PANELS_RUNTIME_CAPABILITY = 'plugins.mobile-panels.v1' as const
