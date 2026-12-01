import { addFailure, type DiscoveryValidationContext } from './discovery-manifest-failures'
import { readInteger, readObject, rejectUnknownMembers } from './discovery-manifest-readers'
import type { SaelixConnectLimits } from './discovery-manifest-types'
import type { JsonObject } from './discovery-json-value'

const LIMIT_MEMBERS = [
  'defaultPageSize',
  'maxPageSize',
  'issueDescriptionMaxChars',
  'commentMaxChars',
  'attachmentMaxBytes',
  'requestTimeoutSeconds',
  'requestsPerMinute',
  'cursorMaxLength',
  'idempotencyRetentionHours'
] as const

export function readLimits(
  root: JsonObject,
  context: DiscoveryValidationContext
): SaelixConnectLimits | undefined {
  const limits = readObject(
    root,
    'limits',
    '',
    { missing: 'manifest_missing_member', invalid: 'limits_invalid' },
    context
  )
  if (limits === undefined) {
    return undefined
  }
  rejectUnknownMembers(limits, LIMIT_MEMBERS, '/limits', context)
  const defaultPageSize = readInteger(
    limits,
    'defaultPageSize',
    '/limits',
    { invalid: 'limits_invalid' },
    context,
    { minimum: 1, maximum: 200 }
  )
  const maxPageSize = readInteger(
    limits,
    'maxPageSize',
    '/limits',
    { invalid: 'limits_invalid' },
    context,
    { minimum: 1, maximum: 200 }
  )
  const issueDescriptionMaxChars = readInteger(
    limits,
    'issueDescriptionMaxChars',
    '/limits',
    { invalid: 'limits_invalid' },
    context,
    { minimum: 1_000, maximum: 1_000_000 }
  )
  const commentMaxChars = readInteger(
    limits,
    'commentMaxChars',
    '/limits',
    { invalid: 'limits_invalid' },
    context,
    { minimum: 1_000, maximum: 1_000_000 }
  )
  const attachmentMaxBytes = readInteger(
    limits,
    'attachmentMaxBytes',
    '/limits',
    { invalid: 'limits_invalid' },
    context,
    { minimum: 1_024, maximum: 1_073_741_824 }
  )
  const requestTimeoutSeconds = readInteger(
    limits,
    'requestTimeoutSeconds',
    '/limits',
    { invalid: 'limits_invalid' },
    context,
    { minimum: 5, maximum: 120 }
  )
  const requestsPerMinute = readInteger(
    limits,
    'requestsPerMinute',
    '/limits',
    { invalid: 'limits_invalid' },
    context,
    { minimum: 0, maximum: 100_000 }
  )
  const cursorMaxLength = readInteger(
    limits,
    'cursorMaxLength',
    '/limits',
    { invalid: 'limits_invalid' },
    context,
    { minimum: 64, maximum: 2_048 }
  )
  const idempotencyRetentionHours = readInteger(
    limits,
    'idempotencyRetentionHours',
    '/limits',
    { invalid: 'limits_invalid' },
    context,
    { minimum: 24, maximum: 168 }
  )
  if (
    defaultPageSize === undefined ||
    maxPageSize === undefined ||
    issueDescriptionMaxChars === undefined ||
    commentMaxChars === undefined ||
    attachmentMaxBytes === undefined ||
    requestTimeoutSeconds === undefined ||
    requestsPerMinute === undefined ||
    cursorMaxLength === undefined ||
    idempotencyRetentionHours === undefined
  ) {
    return undefined
  }
  if (defaultPageSize > maxPageSize) {
    addFailure(
      context,
      'limits_default_above_max',
      '/limits/defaultPageSize',
      'must not exceed maxPageSize'
    )
    return undefined
  }
  return {
    defaultPageSize,
    maxPageSize,
    issueDescriptionMaxChars,
    commentMaxChars,
    attachmentMaxBytes,
    requestTimeoutSeconds,
    requestsPerMinute,
    cursorMaxLength,
    idempotencyRetentionHours
  }
}
