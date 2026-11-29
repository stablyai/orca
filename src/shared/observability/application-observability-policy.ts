/**
 * Kairo has no authorized Studio Saelix telemetry or remote diagnostics service yet.
 * Keep these paths fail-closed; never derive availability from build keys, settings, or environment.
 */
export const APPLICATION_TELEMETRY_CONFIGURED = false
export const REMOTE_DIAGNOSTICS_CONFIGURED = false
export const CRASH_REPORT_UPLOADS_CONFIGURED = false
