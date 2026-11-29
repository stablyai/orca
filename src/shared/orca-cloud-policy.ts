/**
 * Kairo has no authorized Orca-hosted cloud service.
 * Keep this compile-time false; never derive hosted availability from settings, saved
 * credentials, or environment.
 */
export const ORCA_HOSTED_CLOUD_CONFIGURED = false

export const ORCA_HOSTED_CLOUD_UNAVAILABLE_MESSAGE = 'Orca Cloud is not available in Kairo.'
