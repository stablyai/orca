import type { AvatarImageAgent, AvatarImageAgentStatus } from './avatar-generation-contract'

/** The agent Generate opens on: this session's pick or the remembered one while ready, else first ready, else first. */
export function pickAvatarAgent(
  agents: readonly AvatarImageAgentStatus[],
  chosen: AvatarImageAgent | null | undefined,
  remembered?: AvatarImageAgent | null | undefined
): AvatarImageAgent | null {
  const ready = (target: AvatarImageAgent | null | undefined): AvatarImageAgent | undefined =>
    target
      ? agents.find((entry) => entry.agent === target && entry.status !== 'signed-out')?.agent
      : undefined
  return (
    ready(chosen) ??
    ready(remembered) ??
    agents.find((entry) => entry.status === 'ready')?.agent ??
    agents[0]?.agent ??
    null
  )
}
