import { addFailure, type DiscoveryValidationContext } from './discovery-manifest-failures'
import {
  expectConstString,
  readObject,
  readOptionalObject,
  readOptionalString,
  readString,
  rejectUnknownMembers
} from './discovery-manifest-readers'
import type {
  SaelixConnectIdentifierExample,
  SaelixConnectIdentifiers
} from './discovery-manifest-types'
import { parseDiscoveryUrl } from './discovery-url'
import type { JsonObject } from './discovery-json-value'

const IDENTIFIER_MEMBERS = [
  'projectId',
  'projectRef',
  'projectKey',
  'teamRef',
  'issueId',
  'humanIssue',
  'canonicalUriScheme',
  'issueUrlTemplate',
  'projectUrlTemplate',
  'example'
] as const
const EXAMPLE_MEMBERS = ['projectRef', 'projectKey', 'teamRef', 'routePath', 'browserUrl'] as const
const UNRESERVED_SEGMENT = /^(?!\.\.?$)[A-Za-z0-9._~-]+$/
const ROUTE_PATH = /^\/projects\/(?!\.\.?$)[^/]+\/issues$/
const ISSUE_URL_TEMPLATE = /^\{webBaseUrl\}\/[^@?#\s]*\{identifier\}[^@?#\s]*$/
const PROJECT_URL_TEMPLATE = /^\{webBaseUrl\}\/[^@?#\s]*\{projectKey\}[^@?#\s]*$/

export function readIdentifiers(
  root: JsonObject,
  context: DiscoveryValidationContext,
  required: boolean
): SaelixConnectIdentifiers | undefined {
  const identifiers = required
    ? readObject(root, 'identifiers', '', { invalid: 'identifiers_invalid' }, context)
    : readOptionalObject(root, 'identifiers', '', { invalid: 'identifiers_invalid' }, context)
  if (identifiers === undefined) {
    return undefined
  }
  rejectUnknownMembers(identifiers, IDENTIFIER_MEMBERS, '/identifiers', context)
  expectConstString(
    identifiers,
    'projectId',
    '/identifiers',
    'opaque-string',
    'identifiers_invalid',
    context
  )
  expectConstString(
    identifiers,
    'projectRef',
    '/identifiers',
    'opaque-route-reference',
    'identifiers_invalid',
    context
  )
  expectConstString(
    identifiers,
    'projectKey',
    '/identifiers',
    'human-key',
    'identifiers_invalid',
    context
  )
  expectConstString(
    identifiers,
    'teamRef',
    '/identifiers',
    'optional-segment',
    'identifiers_invalid',
    context
  )
  expectConstString(
    identifiers,
    'issueId',
    '/identifiers',
    'opaque-string',
    'identifiers_invalid',
    context
  )
  expectConstString(
    identifiers,
    'canonicalUriScheme',
    '/identifiers',
    'saelix-connect',
    'identifiers_invalid',
    context
  )
  const humanIssue = readString(
    identifiers,
    'humanIssue',
    '/identifiers',
    { invalid: 'identifiers_invalid' },
    context,
    { minLength: 1, maxLength: 100 }
  )
  const issueUrlTemplate = readString(
    identifiers,
    'issueUrlTemplate',
    '/identifiers',
    { invalid: 'identifiers_invalid' },
    context,
    { maxLength: 500, pattern: ISSUE_URL_TEMPLATE }
  )
  const projectUrlTemplate = readString(
    identifiers,
    'projectUrlTemplate',
    '/identifiers',
    { invalid: 'identifiers_invalid' },
    context,
    { maxLength: 500, pattern: PROJECT_URL_TEMPLATE }
  )
  const example = readExample(identifiers, context)
  if (
    humanIssue === undefined ||
    issueUrlTemplate === undefined ||
    projectUrlTemplate === undefined ||
    example === undefined
  ) {
    return undefined
  }
  return {
    projectId: 'opaque-string',
    projectRef: 'opaque-route-reference',
    projectKey: 'human-key',
    teamRef: 'optional-segment',
    issueId: 'opaque-string',
    humanIssue,
    canonicalUriScheme: 'saelix-connect',
    issueUrlTemplate,
    projectUrlTemplate,
    example
  }
}

function readExample(
  identifiers: JsonObject,
  context: DiscoveryValidationContext
): SaelixConnectIdentifierExample | undefined {
  const example = readObject(
    identifiers,
    'example',
    '/identifiers',
    { invalid: 'identifiers_invalid' },
    context
  )
  if (example === undefined) {
    return undefined
  }
  rejectUnknownMembers(example, EXAMPLE_MEMBERS, '/identifiers/example', context)
  const projectRef = readString(
    example,
    'projectRef',
    '/identifiers/example',
    { invalid: 'identifiers_invalid' },
    context,
    { minLength: 1, maxLength: 200, pattern: UNRESERVED_SEGMENT }
  )
  const projectKey = readString(
    example,
    'projectKey',
    '/identifiers/example',
    { invalid: 'identifiers_invalid' },
    context,
    { minLength: 1, maxLength: 100, pattern: UNRESERVED_SEGMENT }
  )
  const teamRef = readOptionalString(
    example,
    'teamRef',
    '/identifiers/example',
    { invalid: 'identifiers_invalid' },
    context,
    { minLength: 1, maxLength: 100, pattern: UNRESERVED_SEGMENT }
  )
  const routePath = readString(
    example,
    'routePath',
    '/identifiers/example',
    { invalid: 'identifiers_invalid' },
    context,
    { maxLength: 500, pattern: ROUTE_PATH }
  )
  const browserUrl = readString(
    example,
    'browserUrl',
    '/identifiers/example',
    { invalid: 'identifiers_invalid' },
    context,
    { maxLength: 2_000 }
  )
  if (browserUrl === undefined) {
    return undefined
  }
  const parsedBrowserUrl = parseDiscoveryUrl(browserUrl, {
    allowLoopbackHttp: false,
    allowQueryAndFragment: true
  })
  if (!parsedBrowserUrl.ok) {
    addFailure(
      context,
      'identifiers_invalid',
      '/identifiers/example/browserUrl',
      parsedBrowserUrl.reason
    )
  }
  if (
    projectRef === undefined ||
    projectKey === undefined ||
    routePath === undefined ||
    !parsedBrowserUrl.ok
  ) {
    return undefined
  }
  const parsed: SaelixConnectIdentifierExample = {
    projectRef,
    projectKey,
    routePath,
    browserUrl
  }
  if (teamRef !== undefined) {
    parsed.teamRef = teamRef
  }
  return parsed
}
