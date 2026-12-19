/** pdf.js asks in 256 KiB chunks but may merge neighbours; the renderer splits anything larger. */
export const PREVIEW_RANGE_READ_MAX_BYTES = 4 * 1024 * 1024

/** Thrown when a range's file version moved; callers must fail rather than save other bytes. */
export const PREVIEW_RANGE_VERSION_CHANGED_MESSAGE = 'The file changed while it was being read.'

/** An image grant's size cap, as the orca-media protocol and the base64 path enforce it. */
export const PREVIEW_IMAGE_MAX_BYTES = 50 * 1024 * 1024
