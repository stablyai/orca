import type { BotGroup } from './bot-group'
import { toRuntimeExecutionHostId, type ExecutionHostId } from '../execution-host/execution-host'

/** A row's key across hosts: ids are random per host, so the same id on two hosts is two rows. */
export function botSidebarEntryKey(owner: { hostId: ExecutionHostId; id: string }): string {
  return `${owner.hostId}/${owner.id}`
}

/** A group's members by row key: its own host's bots as the room saved them, then paired computers'. */
export function botGroupMemberEntryKeys(
  group: Pick<BotGroup, 'members' | 'remoteMembers'> & { hostId: ExecutionHostId }
): string[] {
  return [
    ...group.members.map((member) =>
      botSidebarEntryKey({ hostId: group.hostId, id: member.botId })
    ),
    ...(group.remoteMembers ?? []).map((member) =>
      botSidebarEntryKey({
        hostId: toRuntimeExecutionHostId(member.environmentId),
        id: member.botId
      })
    )
  ]
}
