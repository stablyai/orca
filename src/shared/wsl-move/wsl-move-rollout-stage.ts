/**
 * WSL hosts Stage 1: the setting governs new projects only. A project the user already has in a
 * distro moves only by their own act (accepting the offer for it, or a move they start).
 * Stage 2 lets the orchestrator move bridge projects itself; the remote WSL hosts policy's
 * `autoMoveStage2Hardened` turns it on and off without a release, and a missing or older policy
 * keeps it off.
 */
import type { WslHostsAutoMove } from '../remote-runtime/wsl-hosts/wsl-hosts-policy'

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
