import { addFailure, type DiscoveryValidationContext } from './discovery-manifest-failures'
import {
  readArray,
  readInteger,
  readOptionalArray,
  readOptionalString,
  readString,
  rejectUnknownMembers
} from './discovery-manifest-readers'
import type { SaelixConnectCapability, SaelixConnectProfile } from './discovery-manifest-types'
import { isJsonObject, type JsonObject } from './discovery-json-value'

const PROFILE_ID_PATTERN = /^[a-z][a-z0-9-]{1,63}$/
const PROFILE_VERSION_PATTERN = /^[1-9][0-9]*$/
const CAPABILITY_NAME_PATTERN = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/
const PROFILE_MEMBERS = ['id', 'version'] as const
const CAPABILITY_MEMBERS = ['name', 'version', 'tier', 'description'] as const
const TOKENS_REVOKE_CAPABILITY = 'tokens.revoke'
// `03-capabilities.md` sections 3-4: revocation is conditional; planning adds its Level 2 set.
const PLANNING_LEVEL_2_CAPABILITIES = [
  'projects.read',
  'issues.read',
  'issues.list',
  'comments.read',
  'agentContext.read'
] as const

export function readProfiles(
  root: JsonObject,
  context: DiscoveryValidationContext
): SaelixConnectProfile[] | undefined {
  const seenIds = new Set<string>()
  return readOptionalArray(
    root,
    'profiles',
    '',
    { invalid: 'profiles_invalid' },
    context,
    (value, path) => readProfile(value, path, context, seenIds),
    { maxItems: 20 }
  )
}

function readProfile(
  value: unknown,
  path: string,
  context: DiscoveryValidationContext,
  seenIds: Set<string>
): SaelixConnectProfile | undefined {
  if (!isJsonObject(value)) {
    addFailure(context, 'profiles_invalid', path, 'must be an object')
    return undefined
  }
  rejectUnknownMembers(value, PROFILE_MEMBERS, path, context)
  const id = readString(value, 'id', path, { invalid: 'profiles_invalid' }, context, {
    pattern: PROFILE_ID_PATTERN
  })
  const version = readString(value, 'version', path, { invalid: 'profiles_invalid' }, context, {
    pattern: PROFILE_VERSION_PATTERN
  })
  if (id === undefined || version === undefined) {
    return undefined
  }
  if (seenIds.has(id)) {
    addFailure(context, 'profiles_invalid', `${path}/id`, 'duplicates an earlier profile id')
    return undefined
  }
  seenIds.add(id)
  return { id, version }
}

export function readCapabilities(
  root: JsonObject,
  context: DiscoveryValidationContext,
  planningProfilePresent: boolean,
  authenticationPresent: boolean
): SaelixConnectCapability[] | undefined {
  const seenNames = new Set<string>()
  const capabilities = readArray(
    root,
    'capabilities',
    '',
    { missing: 'manifest_missing_member', invalid: 'capabilities_invalid' },
    context,
    (value, path) => readCapability(value, path, context, seenNames),
    { minItems: 1 }
  )
  if (capabilities === undefined) {
    return undefined
  }
  const names = new Set(capabilities.map((capability) => capability.name))
  if (authenticationPresent && !names.has(TOKENS_REVOKE_CAPABILITY)) {
    addFailure(
      context,
      'capability_core_missing',
      '/capabilities',
      `a non-empty api.authentication requires "${TOKENS_REVOKE_CAPABILITY}"`
    )
  }
  if (planningProfilePresent) {
    for (const capability of PLANNING_LEVEL_2_CAPABILITIES) {
      if (!names.has(capability)) {
        addFailure(
          context,
          'capability_core_missing',
          '/capabilities',
          `the planning profile requires "${capability}"`
        )
      }
    }
  }
  return capabilities
}

function readCapability(
  value: unknown,
  path: string,
  context: DiscoveryValidationContext,
  seenNames: Set<string>
): SaelixConnectCapability | undefined {
  if (!isJsonObject(value)) {
    addFailure(context, 'capabilities_invalid', path, 'must be an object')
    return undefined
  }
  rejectUnknownMembers(value, CAPABILITY_MEMBERS, path, context)
  const name = readString(value, 'name', path, { invalid: 'capability_name_invalid' }, context, {
    maxLength: 80,
    pattern: CAPABILITY_NAME_PATTERN
  })
  const version = readInteger(
    value,
    'version',
    path,
    { invalid: 'capability_version_invalid' },
    context,
    { minimum: 1, maximum: 99 }
  )
  const tier = readString(value, 'tier', path, { invalid: 'capability_tier_invalid' }, context)
  if (tier !== undefined && tier !== 'core' && tier !== 'optional') {
    addFailure(context, 'capability_tier_invalid', `${path}/tier`, 'must be core or optional')
    return undefined
  }
  const description = readOptionalString(
    value,
    'description',
    path,
    { invalid: 'capability_description_invalid' },
    context,
    { minLength: 1, maxLength: 500 }
  )
  if (name === undefined || version === undefined || tier === undefined) {
    return undefined
  }
  if (seenNames.has(name)) {
    addFailure(context, 'capability_duplicate', `${path}/name`, 'duplicates an earlier capability')
    return undefined
  }
  seenNames.add(name)
  return description === undefined ? { name, version, tier } : { name, version, tier, description }
}
