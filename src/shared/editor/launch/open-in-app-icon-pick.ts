// One English table for custom Open in app icon refusals: main builds the wire error, renderer translates by code.
export const OPEN_IN_APP_ICON_PICK_FAILURE_COPY = {
  unsupportedFormat: 'App icons must be PNG, JPEG, WebP, or ICO files.',
  tooLarge: 'App icon image must be 2MB or smaller.',
  undecodable: 'Could not read that image file.'
} as const

export type OpenInAppIconPickFailureCode = keyof typeof OPEN_IN_APP_ICON_PICK_FAILURE_COPY

export type OpenInAppIconPickFailure = { ok: false; error: string; errorCode?: string }

export type OpenInAppIconPendingImage = {
  bytes: Uint8Array
  mimeType: 'image/webp'
}

export type OpenInAppIconPickResult =
  | { dataUrl: string; fileName: string }
  | { pendingImage: OpenInAppIconPendingImage; fileName: string }
  | OpenInAppIconPickFailure
  | null

export function openInAppIconPickFailure(
  errorCode: OpenInAppIconPickFailureCode
): OpenInAppIconPickFailure {
  return { ok: false, error: OPEN_IN_APP_ICON_PICK_FAILURE_COPY[errorCode], errorCode }
}
