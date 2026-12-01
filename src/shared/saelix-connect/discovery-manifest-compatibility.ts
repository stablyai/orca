import { addFailure, type DiscoveryValidationContext } from './discovery-manifest-failures'
import {
  readArray,
  readInteger,
  readObject,
  readString,
  readTrue,
  rejectUnknownMembers
} from './discovery-manifest-readers'
import type { SaelixConnectCompatibility } from './discovery-manifest-types'
import type { JsonObject } from './discovery-json-value'

const COMPATIBILITY_MEMBERS = [
  'supportedMajors',
  'minimumProtocolVersion',
  'deprecationNoticeDays',
  'additiveFields'
] as const
const CONSUMER_MAJOR = 1
const PROTOCOL_VERSION_PATTERN = /^1\.[0-9]+$/

export function readCompatibility(
  root: JsonObject,
  context: DiscoveryValidationContext
): SaelixConnectCompatibility | undefined {
  const compatibility = readObject(
    root,
    'compatibility',
    '',
    { missing: 'manifest_missing_member', invalid: 'compatibility_invalid' },
    context
  )
  if (compatibility === undefined) {
    return undefined
  }
  rejectUnknownMembers(compatibility, COMPATIBILITY_MEMBERS, '/compatibility', context)
  const supportedMajors = readArray(
    compatibility,
    'supportedMajors',
    '/compatibility',
    { invalid: 'compatibility_invalid' },
    context,
    (value, path) => readSupportedMajor(value, path, context),
    { minItems: 1 }
  )
  const minimumProtocolVersion = readString(
    compatibility,
    'minimumProtocolVersion',
    '/compatibility',
    { invalid: 'compatibility_invalid' },
    context,
    { pattern: PROTOCOL_VERSION_PATTERN }
  )
  const deprecationNoticeDays = readInteger(
    compatibility,
    'deprecationNoticeDays',
    '/compatibility',
    { invalid: 'compatibility_invalid' },
    context,
    { minimum: 30, maximum: 365 }
  )
  const additiveFields = readTrue(
    compatibility,
    'additiveFields',
    '/compatibility',
    { invalid: 'compatibility_invalid' },
    context
  )
  if (
    supportedMajors === undefined ||
    minimumProtocolVersion === undefined ||
    deprecationNoticeDays === undefined ||
    additiveFields === undefined
  ) {
    return undefined
  }
  if (new Set(supportedMajors).size !== supportedMajors.length) {
    addFailure(
      context,
      'compatibility_invalid',
      '/compatibility/supportedMajors',
      'must not repeat a major'
    )
    return undefined
  }
  if (!supportedMajors.includes(CONSUMER_MAJOR)) {
    addFailure(
      context,
      'compatibility_major_unsupported',
      '/compatibility/supportedMajors',
      'does not include the major this consumer implements'
    )
    return undefined
  }
  return {
    supportedMajors,
    minimumProtocolVersion,
    deprecationNoticeDays,
    additiveFields: true
  }
}

function readSupportedMajor(
  value: unknown,
  path: string,
  context: DiscoveryValidationContext
): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    addFailure(context, 'compatibility_invalid', path, 'must be a positive integer')
    return undefined
  }
  return value
}
