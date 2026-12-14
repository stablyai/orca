import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/**
 * Remote kill switch for WSL hosts. `block` closes the internal gate on the next launch, so saved
 * hosts and moved projects stay served (`serve-only`) while nothing new is added or moved.
 */
export const WSL_HOSTS_POLICY_MAX_BYTES = 16 * 1024

// Not strict: a field added later must not make older builds drop the whole policy.
const WslHostsPolicySchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    /** Monotonic: a lower or equal revision never replaces the cached one. */
    revision: z.number().int().positive(),
    wslHosts: z.enum(['allow', 'block']),
    /**
     * With `block` only. `bring-back` is retired: a block keeps moved projects on their hosts either
     * way; the value is still read so telemetry can report it. An unknown value reads as `keep`.
     */
    movedProjects: z.enum(['keep', 'bring-back']).optional().catch(undefined),
    /**
     * Stage 2: whether the orchestrator moves bridge projects on its own, as on/off or the percent
     * of installs. Absent, or a value this build can't read, is off. Older names are never read
     * again, and never published: builds up to v1.4.304 obey `autoMove` and can boot a distro that
     * is stopping; v1.4.305–v1.4.309 obey `autoMoveStage2` without the Stage 2 hardening (they
     * retry path conflicts, show the move dialog on Orca's own attempts, and sleep terminals the
     * user can see).
     */
    autoMoveStage2Hardened: z
      .union([z.boolean(), z.number().min(0).max(100)])
      .optional()
      .catch(undefined),
    /**
     * The bridge's end state: local `\\wsl.localhost` projects show offline (no terminals, agents,
     * Git or file access through the bridge) with Move or Remove. Only `true` turns it on; absent,
     * or a value this build can't read, is off. Older builds never read it.
     */
    bridgeOffline: z.boolean().optional().catch(undefined)
  })
)

export type WslHostsPolicy = z.infer<typeof WslHostsPolicySchema>

export type WslHostsPolicyParse =
  | { ok: true; policy: WslHostsPolicy }
  | { ok: false; error: string }

export function parseWslHostsPolicy(text: string): WslHostsPolicyParse {
  if (new TextEncoder().encode(text).byteLength > WSL_HOSTS_POLICY_MAX_BYTES) {
    return { ok: false, error: `larger than ${WSL_HOSTS_POLICY_MAX_BYTES} bytes` }
  }
  try {
    return { ok: true, policy: WslHostsPolicySchema.parse(JSON.parse(text)) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** `missing` (none cached, or unreadable) blocks nothing: the local gate alone decides. */
export type WslHostsPolicyState = 'allow' | 'block' | 'missing'

export function wslHostsPolicyState(policy: WslHostsPolicy | null): WslHostsPolicyState {
  return policy?.wslHosts ?? 'missing'
}

export type WslHostsMovedProjects = 'keep' | 'bring-back'

/** `keep` unless the policy blocks and asks for moved projects back. */
export function wslHostsPolicyMovedProjects(policy: WslHostsPolicy | null): WslHostsMovedProjects {
  return policy?.wslHosts === 'block' && policy.movedProjects === 'bring-back'
    ? 'bring-back'
    : 'keep'
}

/** The policy's Stage 2 rollout: `true`/`false`, or the percent of installs. Off under a block. */
export type WslHostsAutoMove = boolean | number

export function wslHostsPolicyAutoMove(policy: WslHostsPolicy | null): WslHostsAutoMove {
  return policy?.wslHosts === 'allow' ? (policy.autoMoveStage2Hardened ?? false) : false
}

/**
 * Whether leftover bridge projects show offline. A block doesn't undo it: once the bridge is gone
 * there is nothing to fall back to, so a block only stops new moves and host connects. Publishing
 * `bridgeOffline: false` (or dropping it) turns it off at the next launch.
 */
export function wslHostsPolicyBridgeOffline(policy: WslHostsPolicy | null): boolean {
  return policy?.bridgeOffline === true
}
