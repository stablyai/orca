const UUID_SEGMENT = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const UNRESERVED_SEGMENT = '(?!\\.\\.?(?:/|$))[A-Za-z0-9._~-]+'
const RESOURCE_URI_MAX_LENGTH = 1000
const INSTALLATION_URI = new RegExp(`^saelix-connect://(${UUID_SEGMENT})$`)
const RESOURCE_URI_PATTERNS = {
  project: new RegExp(`^saelix-connect://(${UUID_SEGMENT})/project/(${UNRESERVED_SEGMENT})$`),
  issue: new RegExp(`^saelix-connect://(${UUID_SEGMENT})/issue/(${UNRESERVED_SEGMENT})$`),
  comment: new RegExp(
    `^saelix-connect://(${UUID_SEGMENT})/issue/(${UNRESERVED_SEGMENT})/comment/(${UNRESERVED_SEGMENT})$`
  ),
  link: new RegExp(
    `^saelix-connect://(${UUID_SEGMENT})/issue/(${UNRESERVED_SEGMENT})/link/(${UNRESERVED_SEGMENT})$`
  ),
  attachment: new RegExp(`^saelix-connect://(${UUID_SEGMENT})/attachment/(${UNRESERVED_SEGMENT})$`)
} as const

export type MiotsuResourceKind = keyof typeof RESOURCE_URI_PATTERNS

export type MiotsuParsedResourceUri = {
  kind: MiotsuResourceKind
  installationId: string
  id: string
  /** Present for comment and link shapes, which nest under an issue. */
  issueId?: string
}

export type MiotsuResourceIdentityExpectation = {
  kind: MiotsuResourceKind
  installationId: string
  id: string
  issueId?: string
}

export type MiotsuIdentityResult<T> = { ok: true; value: T } | { ok: false; reason: string }

const ROUTE_SEGMENT = /^(?!\.\.?$)[A-Za-z0-9._~-]+$/

/** An id or route ref usable as one path segment; `.` and `..` are never ids. */
export function isMiotsuRouteSegment(value: unknown): value is string {
  return typeof value === 'string' && ROUTE_SEGMENT.test(value)
}

export function isMiotsuInstallationId(value: unknown): value is string {
  return typeof value === 'string' && new RegExp(`^${UUID_SEGMENT}$`).test(value)
}

export function miotsuInstallationUri(installationId: string): string {
  return `saelix-connect://${installationId}`
}

export function parseMiotsuInstallationUri(
  value: string,
  expectedInstallationId?: string
): MiotsuIdentityResult<string> {
  const match = INSTALLATION_URI.exec(value)
  if (match === null) {
    return { ok: false, reason: 'must be saelix-connect://<lowercase installation UUID>' }
  }
  const installationId = match[1]!
  if (expectedInstallationId !== undefined && installationId !== expectedInstallationId) {
    return { ok: false, reason: 'installation id does not match the manifest' }
  }
  return { ok: true, value: installationId }
}

/** Parses one of the five canonical resource URI shapes without comparing it to an identity. */
export function parseMiotsuResourceUri(
  value: string
): MiotsuIdentityResult<MiotsuParsedResourceUri> {
  if (value.length > RESOURCE_URI_MAX_LENGTH) {
    return { ok: false, reason: 'must be at most 1000 characters' }
  }
  const comment = RESOURCE_URI_PATTERNS.comment.exec(value)
  if (comment !== null) {
    return {
      ok: true,
      value: { kind: 'comment', installationId: comment[1]!, issueId: comment[2]!, id: comment[3]! }
    }
  }
  const link = RESOURCE_URI_PATTERNS.link.exec(value)
  if (link !== null) {
    return {
      ok: true,
      value: { kind: 'link', installationId: link[1]!, issueId: link[2]!, id: link[3]! }
    }
  }
  const project = RESOURCE_URI_PATTERNS.project.exec(value)
  if (project !== null) {
    return { ok: true, value: { kind: 'project', installationId: project[1]!, id: project[2]! } }
  }
  const issue = RESOURCE_URI_PATTERNS.issue.exec(value)
  if (issue !== null) {
    return { ok: true, value: { kind: 'issue', installationId: issue[1]!, id: issue[2]! } }
  }
  const attachment = RESOURCE_URI_PATTERNS.attachment.exec(value)
  if (attachment !== null) {
    return {
      ok: true,
      value: { kind: 'attachment', installationId: attachment[1]!, id: attachment[2]! }
    }
  }
  return { ok: false, reason: 'must match a canonical saelix-connect resource URI' }
}

/**
 * A canonical URI must agree with the identity it represents: same kind, the manifest installation
 * id, the sibling id and, for comment and link, the owning issue id. REQ-104.
 */
export function validateMiotsuResourceUri(
  value: string,
  expected: MiotsuResourceIdentityExpectation
): MiotsuIdentityResult<MiotsuParsedResourceUri> {
  const parsed = parseMiotsuResourceUri(value)
  if (!parsed.ok) {
    return parsed
  }
  const identity = parsed.value
  if (identity.kind !== expected.kind) {
    return { ok: false, reason: 'canonical URI shape does not match the identity kind' }
  }
  if (identity.installationId !== expected.installationId) {
    return { ok: false, reason: 'installation id does not match the manifest' }
  }
  if (identity.id !== expected.id) {
    return { ok: false, reason: 'resource id does not match the identity' }
  }
  if (
    (identity.kind === 'comment' || identity.kind === 'link') &&
    identity.issueId !== expected.issueId
  ) {
    return { ok: false, reason: 'owning issue id does not match the identity' }
  }
  return parsed
}
