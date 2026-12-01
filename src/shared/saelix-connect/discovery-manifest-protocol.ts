import { addFailure, type DiscoveryValidationContext } from './discovery-manifest-failures'
import {
  readObject,
  readOptionalString,
  readString,
  rejectUnknownMembers
} from './discovery-manifest-readers'
import type {
  SaelixConnectApplication,
  SaelixConnectInstallation
} from './discovery-manifest-types'
import type { JsonObject } from './discovery-json-value'

const PROTOCOL = 'saelix-connect'
const APPLICATION_ID_PATTERN = /^[a-z][a-z0-9-]{1,63}$/
const APPLICATION_VERSION_PATTERN = /^[0-9]+\.[0-9]+(\.[0-9]+([-+][0-9A-Za-z.-]+)?)?$/
const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const DATE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/
const PROTOCOL_VERSION_PATTERN = /^(\d+)\.(\d+)$/
const APPLICATION_MEMBERS = ['id', 'name', 'version', 'vendor'] as const
const INSTALLATION_MEMBERS = ['id', 'createdAt'] as const

/** Protocol and major are a gate: nothing else runs until the consumer speaks this manifest. */
export function readProtocolVersion(
  root: JsonObject,
  context: DiscoveryValidationContext
): string | undefined {
  const protocol = readString(
    root,
    'protocol',
    '',
    { missing: 'manifest_missing_member', invalid: 'protocol_unsupported' },
    context
  )
  if (protocol === undefined) {
    return undefined
  }
  if (protocol !== PROTOCOL) {
    addFailure(context, 'protocol_unsupported', '/protocol', `must be "${PROTOCOL}"`)
    return undefined
  }
  const protocolVersion = readString(
    root,
    'protocolVersion',
    '',
    { missing: 'manifest_missing_member', invalid: 'protocol_version_invalid' },
    context
  )
  if (protocolVersion === undefined) {
    return undefined
  }
  const match = PROTOCOL_VERSION_PATTERN.exec(protocolVersion)
  if (match === null) {
    addFailure(context, 'protocol_version_invalid', '/protocolVersion', 'must be major.minor')
    return undefined
  }
  if (Number(match[1]) !== 1) {
    addFailure(
      context,
      'protocol_incompatible',
      '/protocolVersion',
      'major version is not implemented by this consumer'
    )
    return undefined
  }
  return protocolVersion
}

export function readApplication(
  root: JsonObject,
  context: DiscoveryValidationContext
): SaelixConnectApplication | undefined {
  const application = readObject(
    root,
    'application',
    '',
    { missing: 'manifest_missing_member', invalid: 'manifest_member_invalid' },
    context
  )
  if (application === undefined) {
    return undefined
  }
  rejectUnknownMembers(application, APPLICATION_MEMBERS, '/application', context)
  const id = readString(
    application,
    'id',
    '/application',
    { invalid: 'application_id_invalid' },
    context,
    { pattern: APPLICATION_ID_PATTERN }
  )
  const name = readString(
    application,
    'name',
    '/application',
    { invalid: 'application_name_invalid' },
    context,
    { minLength: 1, maxLength: 100 }
  )
  const version = readOptionalString(
    application,
    'version',
    '/application',
    { invalid: 'application_version_invalid' },
    context,
    { maxLength: 100, pattern: APPLICATION_VERSION_PATTERN }
  )
  const vendor = readOptionalString(
    application,
    'vendor',
    '/application',
    { invalid: 'application_vendor_invalid' },
    context,
    { minLength: 1, maxLength: 100 }
  )
  if (id === undefined || name === undefined) {
    return undefined
  }
  const parsed: SaelixConnectApplication = { id, name }
  if (version !== undefined) {
    parsed.version = version
  }
  if (vendor !== undefined) {
    parsed.vendor = vendor
  }
  return parsed
}

export function readInstallation(
  root: JsonObject,
  context: DiscoveryValidationContext
): SaelixConnectInstallation | undefined {
  const installation = readObject(
    root,
    'installation',
    '',
    { missing: 'manifest_missing_member', invalid: 'manifest_member_invalid' },
    context
  )
  if (installation === undefined) {
    return undefined
  }
  rejectUnknownMembers(installation, INSTALLATION_MEMBERS, '/installation', context)
  const id = readString(
    installation,
    'id',
    '/installation',
    { invalid: 'identity_invalid' },
    context,
    { pattern: UUID_PATTERN }
  )
  const createdAt = readOptionalString(
    installation,
    'createdAt',
    '/installation',
    { invalid: 'identity_invalid' },
    context,
    { pattern: DATE_TIME_PATTERN }
  )
  if (createdAt !== undefined && Number.isNaN(Date.parse(createdAt))) {
    addFailure(context, 'identity_invalid', '/installation/createdAt', 'must be a date-time')
  }
  if (id === undefined) {
    return undefined
  }
  return createdAt === undefined ? { id } : { id, createdAt }
}
