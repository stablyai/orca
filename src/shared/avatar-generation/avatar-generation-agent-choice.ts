import type { AvatarImageAgent, AvatarImageAgentStatus } from './avatar-generation-contract'

/** The agent Generate opens on: this session's pick or the remembered one unless signed out, else the
 *  first ready, else one still checking, else null. */
export function pickAvatarAgent(
  agents: readonly AvatarImageAgentStatus[],
  chosen: AvatarImageAgent | null | undefined,
  remembered?: AvatarImageAgent | null | undefined
): AvatarImageAgent | null {
  const usable = (target: AvatarImageAgent | null | undefined): AvatarImageAgent | undefined =>
    target
      ? agents.find((entry) => entry.agent === target && entry.status !== 'signed-out')?.agent
      : undefined
  return (
    usable(chosen) ??
    usable(remembered) ??
    agents.find((entry) => entry.status === 'ready')?.agent ??
    agents.find((entry) => entry.status === 'checking')?.agent ??
    null
  )
}
