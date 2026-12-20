/**
 * WSL hosts Stage 1: the setting governs new projects only. A project the user already has in a
 * distro moves only by their own act (accepting the offer for it, or a move they start).
 * Stage 2 lets the orchestrator move bridge projects itself. It ships in code, staged by percent:
 * WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT is the rollout, widened release by release. The kill
 * switch is a patch release that sets it to 0. No policy is published any more; a cached or
 * downloaded WSL hosts policy that names `autoMoveStage2Hardened` still wins over the constant,
 * and its `wslHosts: 'block'` still turns Stage 2 off (wsl-hosts-policy.ts).
 */
import type { WslHostsAutoMove } from '../remote-runtime/wsl-hosts/wsl-hosts-policy'

/** The percent of installs (by their 0–99 bucket) that Stage 2 reaches; 0 is off, 100 everyone. */
export const WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT = 50

/**
 * The bridge's end state (local `\\wsl.localhost` projects offline), staged the same way and by the
 * same bucket, so it only ever reaches installs Stage 2 already moves for. Dormant at 0: a later
 * release raises it once Stage 2 has run a release. Its kill switch is a patch release setting 0.
 */
export const WSL_BRIDGE_OFFLINE_DEFAULT_ROLLOUT_PERCENT = 0

/**
 * Slice 9e: a finished move's retained local rows leave once their host holds the project and the
 * grace has passed. Staged by the same bucket; dormant at 0 until a release raises it. Its kill
 * switch is a patch release setting 0: rows already purged stay purged, and nothing else changes.
 * Downgrade floor: raise it only once every downgrade target carries #74345 (and so 9a-9d).
 */
export const WSL_MOVED_ROW_PURGE_DEFAULT_ROLLOUT_PERCENT = 0

/** Buckets run 0–99; an install without one is only in a rollout that reaches everyone. */
export function wslMoveAutoMovesBridgeProjects(
  rollout: WslHostsAutoMove,
  bucket: number | null
): boolean {
  if (typeof rollout === 'boolean') {
    return rollout
  }
  return rollout >= 100 || (bucket !== null && bucket < rollout)
}
