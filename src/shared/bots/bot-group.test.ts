import { expect, it } from 'vitest'
import { canRemoveBotGroupMember, type BotGroup } from './bot-group'

const membersOn = (...hosts: string[]): BotGroup['members'] =>
  hosts.map((hostId) => ({ botId: `bot@${hostId}`, sessionId: `session@${hostId}` }))

it("keeps a group chat's last bot on its host computer", () => {
  expect(canRemoveBotGroupMember({ hostId: 'local', members: membersOn('local') }, 'local')).toBe(
    false
  )
  expect(
    canRemoveBotGroupMember(
      { hostId: 'local', members: membersOn('local', 'runtime:office') },
      'local'
    )
  ).toBe(true)
  expect(
    canRemoveBotGroupMember({ hostId: 'local', members: membersOn('local') }, 'runtime:office')
  ).toBe(true)
})
