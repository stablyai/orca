/** Content Security Policies for inline native-chat visuals.
 * Allow pinned-CDN scripts/styles/fonts/images only when no local host images are present; block fetch/sockets/frames/forms.
 * Pages with host-resolved local images strip every external CDN origin and restrict scripts to the host's own
 * per-document bootstrap nonce so author scripts, javascript: URLs, and nested srcdoc frames cannot execute. */

export const NATIVE_CHAT_VISUAL_CDN_ORIGINS = [
  'https://cdn.jsdelivr.net',
  'https://unpkg.com',
  'https://cdnjs.cloudflare.com',
  'https://esm.sh',
  'https://fonts.googleapis.com',
  'https://fonts.gstatic.com'
] as const

const CDN_ASSET_SOURCES = `'unsafe-inline' data: blob: ${NATIVE_CHAT_VISUAL_CDN_ORIGINS.join(' ')}`
const CDN_MEDIA_SOURCES = `data: blob: ${NATIVE_CHAT_VISUAL_CDN_ORIGINS.join(' ')}`
const ISOLATED_STYLE_SOURCES = "'unsafe-inline' data: blob:"
const ISOLATED_MEDIA_SOURCES = 'data: blob:'
const NONCE_PATTERN = /^[A-Za-z0-9+/=_-]{16,128}$/

function policyWithoutBase(options: {
  allowExternalOrigins: boolean
  scriptNonce?: string
}): string[] {
  const scriptSrc = options.allowExternalOrigins
    ? CDN_ASSET_SOURCES
    : options.scriptNonce && NONCE_PATTERN.test(options.scriptNonce)
      ? `'nonce-${options.scriptNonce}'`
      : "'none'"
  const styleSrc = options.allowExternalOrigins ? CDN_ASSET_SOURCES : ISOLATED_STYLE_SOURCES
  const mediaSources = options.allowExternalOrigins ? CDN_MEDIA_SOURCES : ISOLATED_MEDIA_SOURCES
  return [
    "default-src 'none'",
    `script-src ${scriptSrc}`,
    `style-src ${styleSrc}`,
    `font-src ${mediaSources}`,
    `img-src ${mediaSources}`,
    "connect-src 'none'",
    "frame-src 'none'",
    "child-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "media-src 'none'",
    "manifest-src 'none'",
    "form-action 'none'"
  ]
}

export const NATIVE_CHAT_VISUAL_CSP = [
  ...policyWithoutBase({ allowExternalOrigins: true }),
  "base-uri 'none'"
].join('; ')

/** Policy for visuals carrying host-resolved local images: no external origins and only the bootstrap nonce may execute. */
export function nativeChatVisualIsolatedCsp(scriptNonce?: string): string {
  return [
    ...policyWithoutBase({ allowExternalOrigins: false, scriptNonce }),
    "base-uri 'none'"
  ].join('; ')
}

/** Mobile URL-less visual hosts must admit about: bases so inherited CSP permits the child’s about:srcdoc base.
 * The child’s own policy then rejects every other base; CSP cannot name that exact URL. */
export const NATIVE_CHAT_VISUAL_HOST_CSP = [
  ...policyWithoutBase({ allowExternalOrigins: true }),
  'base-uri about:'
].join('; ')
