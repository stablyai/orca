// Shared building blocks of the Orca Cloud Bots wire (C1 and C1d). Schemas only: no permission,
// phase or capability logic lives here (the server computes those and returns them).
// Imports zod only, so Sandbox Control and the connector mirror can read it through the desktop pin.
import * as z from 'zod'

/** Every request carries the wire version. A breaking change adds `v: 2` beside `v: 1`. */
export const WIRE_VERSION = 1 as const
export const WireVersion = z.literal(WIRE_VERSION)

/**
 * An enum the server may extend without a version bump. A response value this client doesn't
 * know parses as 'unknown', so an older client keeps working and renders a neutral state.
 */
export function openEnum<const T extends readonly [string, ...string[]]>(values: T) {
  return z.enum([...values, 'unknown']).catch('unknown')
}

/** A client mutating request's idempotency key, stored with its body hash (409 on reuse). */
export const RequestId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,64}$/, 'requestId must be 8-64 of [A-Za-z0-9_-]')

const HEX24 = '[0-9a-f]{24}'
const prefixedId = (prefix: string) =>
  z.string().regex(new RegExp(`^${prefix}_${HEX24}$`), `expected ${prefix}_ plus 24 lowercase hex`)

// DESIGN 2.1 id prefixes.
export const BotId = prefixedId('cb')
export const RunId = prefixedId('cbr')
export const ConversationId = prefixedId('cbc')
export const TurnId = prefixedId('cbt')
export const TaskId = prefixedId('cbk')
export const AttemptId = prefixedId('cba')
export const WorkspaceId = prefixedId('cbw')
export const EffectId = prefixedId('cbe')
export const ApprovalId = prefixedId('cbp')
export const GrantId = prefixedId('cbg')
export const RouteId = prefixedId('cbo')
export const EventId = prefixedId('cbv')
export const ArtifactId = prefixedId('cbx')
export const PublicationId = prefixedId('cbq')
/** Personal delegation attempts (C1d), minted by the desktop from its dispatch id. */
export const DelegationAttemptId = prefixedId('cbd')
/** Bot memory notes (WS-14). */
export const MemoryId = prefixedId('cby')

/** A task's key inside its run, chosen by the lead's plan (`task_plan`). */
export const TaskKey = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/, 'task key: [a-z0-9-], 1-48')

export const GitSha = z.string().regex(/^[0-9a-f]{40}$/, 'expected a 40-hex commit sha')
export const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/, 'expected a 64-hex sha256')
/** Milliseconds since the epoch. */
export const EpochMs = z.number().int().nonnegative()
export const UserId = z.string().min(1).max(128)
export const GitRef = z
  .string()
  .regex(/^refs\/heads\/[^\s~^:?*[\\]{1,240}$/, 'expected refs/heads/...')

export const CLOUD_BOT_MACHINE_SIZES = ['standard', 'large'] as const
export const MachineSize = z.enum(CLOUD_BOT_MACHINE_SIZES)

/** `merge`: ask for, cancel and re-verify merges (DESIGN 7.6). */
export const CLOUD_BOT_CAPABILITIES = [
  'ask',
  'inspect',
  'operate',
  'approve',
  'merge',
  'configure'
] as const
/** Request side: exactly the known capabilities. */
export const Capability = z.enum(CLOUD_BOT_CAPABILITIES)
/** Response side: `me.capabilities`, as the server computed them. */
export const MeCapabilities = z.looseObject({
  capabilities: z.array(openEnum(CLOUD_BOT_CAPABILITIES))
})

// Headers.
export const CLOUD_BOTS_ORG_HEADER = 'x-orca-org'
/** Comma list of server features, on every /v1/cloud-bots response. */
export const CLOUD_BOTS_FEATURES_HEADER = 'x-orca-cloud-bots-features'
