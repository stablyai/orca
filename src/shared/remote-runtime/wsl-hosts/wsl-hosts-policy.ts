import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT } from '../../wsl-move/wsl-move-rollout-stage'
import { errorMessage } from '../../errors/error-message'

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
     * of installs. No policy is published any more: Stage 2 ships in code
     * (WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT), and absent, or a value this build can't read,
     * means that default. A policy that names it still wins over the default. Older names are never read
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
     * Git or file access through the bridge) with Move or Remove. `true` or `false` decides it;
     * absent, or a value this build can't read, leaves it to the code's rollout. Older builds read
     * only `true`.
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
    return { ok: false, error: errorMessage(error) }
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

/** The Stage 2 rollout: `true`/`false`, or the percent of installs. */
export type WslHostsAutoMove = boolean | number

/**
 * Stage 2's rollout: the policy's own value when it names one, else the code's. Off under a block.
 * The policy is no longer how Stage 2 is delivered (none is published): the code constant is, and
 * the kill switch is a patch release that sets it to 0.
 */
export function wslHostsPolicyAutoMove(policy: WslHostsPolicy | null): WslHostsAutoMove {
  if (policy?.wslHosts === 'block') {
    return false
  }
  return policy?.autoMoveStage2Hardened ?? WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT
}

/** Whether the policy itself decides Stage 2, so a download this run must confirm it before any
 *  move; the code's own default needs no download. A block decides it too (off). */
export function wslHostsPolicyDecidesAutoMove(policy: WslHostsPolicy | null): boolean {
  return policy?.wslHosts === 'block' || policy?.autoMoveStage2Hardened !== undefined
}

/**
 * The bridge offline rollout a policy decides, as a percent (true 100, false 0); null when it
 * doesn't name one, so the code's rollout applies. A block is off: it turns Stage 2 off too, and
 * offline never reaches an install Stage 2 doesn't move for. While the bridge code still ships, a
 * block is the fast way to bring the bridge back.
 * Revisit when slices 11a/11b (#64268, #64296) remove the bridge paths: then a block can no longer
 * bring the bridge back, and turning offline off would only strand the leftover projects.
 */
export function wslHostsPolicyBridgeOfflineRollout(policy: WslHostsPolicy | null): number | null {
  if (policy?.wslHosts === 'block') {
    return 0
  }
  return policy?.bridgeOffline === undefined ? null : policy.bridgeOffline ? 100 : 0
}
