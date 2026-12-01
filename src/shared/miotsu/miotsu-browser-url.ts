import type { SaelixConnectManifest } from '../saelix-connect/discovery-manifest'

export type MiotsuBrowserUrlTarget =
  | { kind: 'project'; projectKey: string; teamRef?: string }
  | { kind: 'issue'; projectKey: string; teamRef?: string; identifier: string }
  | {
      kind: 'comment'
      projectKey: string
      teamRef?: string
      identifier: string
      commentId: string
    }

export type MiotsuBrowserUrlResult =
  | { ok: true; url: string; source: 'server' | 'template'; ignoredServerUrl: boolean }
  | { ok: false; reason: string }

/**
 * A server `webUrl` is display-only: it is ignored unless it is HTTPS on the manifest web origin.
 * A missing or untrusted URL is derived from the identifiers templates. REQ-108 and REQ-110.
 */
export function resolveMiotsuBrowserUrl(input: {
  manifest: SaelixConnectManifest
  target: MiotsuBrowserUrlTarget
  serverWebUrl?: string
}): MiotsuBrowserUrlResult {
  const webBase = parseWebBase(input.manifest.web.baseUrl)
  if (webBase === null) {
    return { ok: false, reason: 'web.baseUrl is not a usable HTTPS base' }
  }
  const serverUrl =
    input.serverWebUrl === undefined
      ? null
      : trustedServerWebUrl(input.serverWebUrl, webBase, input.target)
  if (serverUrl !== null) {
    return { ok: true, url: serverUrl.toString(), source: 'server', ignoredServerUrl: false }
  }
  const ignoredServerUrl = input.serverWebUrl !== undefined
  const identifiers = input.manifest.identifiers
  if (identifiers === undefined) {
    return {
      ok: false,
      reason: ignoredServerUrl
        ? 'server webUrl ignored and no identifiers template exists'
        : 'no identifiers template exists'
    }
  }
  const template =
    input.target.kind === 'project' ? identifiers.projectUrlTemplate : identifiers.issueUrlTemplate
  const derived = replaceTemplate(template, input.target, input.manifest.web.baseUrl)
  if (!derived.ok) {
    return derived
  }
  const resolved = parseDerivedUrl(derived.url, webBase, input.target)
  if (!resolved.ok) {
    return resolved
  }
  return { ok: true, url: resolved.url, source: 'template', ignoredServerUrl }
}

function parseWebBase(value: string): URL | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') {
      return null
    }
    return url
  } catch {
    return null
  }
}

function trustedServerWebUrl(
  value: string,
  webBase: URL,
  target: MiotsuBrowserUrlTarget
): URL | null {
  try {
    const url = new URL(value)
    if (
      url.protocol !== 'https:' ||
      url.username !== '' ||
      url.password !== '' ||
      url.search !== '' ||
      url.origin !== webBase.origin
    ) {
      return null
    }
    if (target.kind === 'comment') {
      const expected = `#comment-${target.commentId}`
      if (url.hash !== '' && url.hash !== expected) {
        return null
      }
    } else if (url.hash !== '') {
      return null
    }
    return url
  } catch {
    return null
  }
}

function replaceTemplate(
  template: string,
  target: MiotsuBrowserUrlTarget,
  webBaseUrl: string
): { ok: true; url: string } | { ok: false; reason: string } {
  const placeholders = template.match(/\{[^}]+\}/g) ?? []
  for (const placeholder of placeholders) {
    if (
      placeholder !== '{webBaseUrl}' &&
      placeholder !== '{teamRef}' &&
      placeholder !== '{projectKey}' &&
      placeholder !== '{identifier}'
    ) {
      return { ok: false, reason: `template uses an unknown placeholder ${placeholder}` }
    }
  }
  if (template.includes('{teamRef}') && target.teamRef === undefined) {
    return { ok: false, reason: 'template needs a teamRef the identity does not have' }
  }
  if (
    (target.kind === 'issue' || target.kind === 'comment') &&
    !template.includes('{identifier}')
  ) {
    return { ok: false, reason: 'issue template does not name {identifier}' }
  }
  let result = template
    .replaceAll('{webBaseUrl}', webBaseUrl.replace(/\/$/, ''))
    .replaceAll('{projectKey}', encodeURIComponent(target.projectKey))
  if (target.teamRef !== undefined) {
    result = result.replaceAll('{teamRef}', encodeURIComponent(target.teamRef))
  }
  if (target.kind === 'issue' || target.kind === 'comment') {
    result = result.replaceAll('{identifier}', encodeURIComponent(target.identifier))
  }
  if (/\{[^}]+\}/.test(result)) {
    return { ok: false, reason: 'template has an unresolved placeholder' }
  }
  return { ok: true, url: result }
}

function parseDerivedUrl(
  value: string,
  webBase: URL,
  target: MiotsuBrowserUrlTarget
): { ok: true; url: string } | { ok: false; reason: string } {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return { ok: false, reason: 'derived URL is not absolute' }
  }
  if (url.protocol !== 'https:' || url.origin !== webBase.origin) {
    return { ok: false, reason: 'derived URL is not on the web origin' }
  }
  if (url.username !== '' || url.password !== '' || url.search !== '') {
    return { ok: false, reason: 'derived URL carries userinfo or a query' }
  }
  if (!pathStaysUnder(url.pathname, webBase.pathname)) {
    return { ok: false, reason: 'derived URL leaves the web base path' }
  }
  if (target.kind === 'comment') {
    url.hash = `comment-${target.commentId}`
  } else if (url.hash !== '') {
    return { ok: false, reason: 'derived URL carries a fragment' }
  }
  return { ok: true, url: url.toString() }
}

function pathStaysUnder(pathname: string, basePathname: string): boolean {
  const base = basePathname === '/' ? '' : basePathname.replace(/\/$/, '')
  return base === '' || pathname === base || pathname.startsWith(`${base}/`)
}
