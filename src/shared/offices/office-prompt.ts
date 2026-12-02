import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import type { OfficeBotMode } from './office-record'

/**
 * What a member reads first: who sent the work and why other agents may be on it too. The
 * request itself follows unchanged.
 */
export function officeMemberPrompt(args: {
  officeName: string
  agentLabel: string
  otherLabels: readonly string[]
  text: string
}): string {
  const others =
    args.otherLabels.length > 0
      ? ` ${args.otherLabels.join(', ')} got the same request in their own sessions, so keep to your part and say what you changed.`
      : ''
  return [
    `[${args.officeName}] You are ${args.agentLabel}, working for the office.${others}`,
    '',
    args.text
  ].join('\n')
}

/**
 * The Orca Bot's lead session: it plans with the user or hands the parts to the office's agents
 * through Orca's orchestration skill, in the same workspace.
 */
export function officeBotPrompt(args: {
  officeName: string
  mode: Exclude<OfficeBotMode, 'off'>
  memberLabels: readonly { agent: TuiAgent; label: string }[]
  taskGroupName: string | null
  text: string
}): string {
  const roster =
    args.memberLabels.length > 0
      ? args.memberLabels.map((member) => `${member.label} (agent id: ${member.agent})`).join(', ')
      : 'none'
  const where = args.taskGroupName
    ? `Work in this workspace; the office files its sessions under the task group "${args.taskGroupName}".`
    : 'Work in this workspace.'
  const how =
    args.mode === 'delegate'
      ? 'Split the request into parts and hand each part to the best-suited agent from the list using the Orca orchestration skill (dispatch workers in this workspace, not new ones). Ask the user before starting more than two workers. When the workers finish, collect their results and report back in one short summary.'
      : 'Do not start any workers. Discuss the request: propose how to split it and which agent should take each part, and wait for the user to decide.'
  return [
    `[${args.officeName}] You are the Orca Bot for this office. Its agents: ${roster}.`,
    where,
    how,
    '',
    args.text
  ].join('\n')
}
