// Block outbound requests that could exfiltrate grant-readable files.
// Refusals reach the reader through doc-preview-network-block-notice.
// DNS prefetch bypasses these hooks; the guest renderer disables it.
export const DOC_PREVIEW_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self'",
  "object-src 'none'"
  // Electron 43 ignores WebRTC CSP; installDocPreviewGuestPolicy enforces IP handling.
].join('; ')
