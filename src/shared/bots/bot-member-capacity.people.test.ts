import { describe, expect, it } from 'vitest'
import { BOT_MAX_MEMBERS, BotMemberSchema, type BotMember } from '../bot-types'
import { botMembersFullError, planBotMemberAdds, readBotMembersFull } from './bot-member-capacity'

const person = (id: string, extra: Partial<BotMember> = {}): BotMember => ({
  id,
  name: id,
  source: 'slack',
  workspaceId: 'T1',
  ...extra
})
const full = (payload: object) =>
  readBotMembersFull(new Error(`bot_members_full:${JSON.stringify(payload)}`))

describe('a refused add names who, for any reader', () => {
  it('sends the refused people with their standing beside the labelled names', () => {
    const members = Array.from({ length: BOT_MAX_MEMBERS }, (_, i) => person(`M${i}`))
    const kelvin = person('U1', { name: 'Kelvin (guest)', standing: 'guest', plainName: 'Kelvin' })
    const plan = planBotMemberAdds(members, [kelvin, person('U2', { name: 'Bo' })])
    expect(plan.ok).toBe(false)
    const refused = !plan.ok && readBotMembersFull(botMembersFullError(plan.full))
    expect(refused).toEqual({
      scope: 'bot',
      limit: BOT_MAX_MEMBERS,
      names: ['Kelvin (guest)', 'Bo'],
      people: [
        { id: 'U1', name: 'Kelvin (guest)', standing: 'guest', plainName: 'Kelvin' },
        { id: 'U2', name: 'Bo' }
      ]
    })
  })

  it('keeps two people of one name apart, each with their own standing', () => {
    const refused = full({
      scope: 'bot',
      limit: 200,
      names: ['Dana (guest)', 'Dana'],
      people: [
        { id: 'U1', name: 'Dana (guest)', standing: 'guest', plainName: 'Dana' },
        { id: 'U2', name: 'Dana' }
      ]
    })
    expect(refused?.people?.map((entry) => entry.id)).toEqual(['U1', 'U2'])
    expect(refused?.people?.[1]).not.toHaveProperty('standing')
  })

  it('reads an older host’s error, which has names only', () => {
    expect(full({ scope: 'workspace', limit: 50, names: ['Kelvin (guest)'] })).toEqual({
      scope: 'workspace',
      limit: 50,
      names: ['Kelvin (guest)']
    })
  })

  it('keeps stored names past 200 characters when a 200-char plainName carries its standing label', () => {
    const plainName = 'x'.repeat(200)
    const guest = BotMemberSchema.parse(
      person('U1', { name: `${plainName} (guest)`, standing: 'guest', plainName })
    )
    const external = BotMemberSchema.parse(
      person('U2', { name: `${plainName} (external)`, standing: 'external', plainName })
    )
    const members = Array.from({ length: BOT_MAX_MEMBERS }, (_, i) => person(`M${i}`))
    const plan = planBotMemberAdds(members, [guest, external])
    expect(plan.ok).toBe(false)
    const refused = !plan.ok ? readBotMembersFull(botMembersFullError(plan.full)) : null
    expect(refused?.people).toEqual([
      { id: 'U1', name: `${plainName} (guest)`, standing: 'guest', plainName },
      { id: 'U2', name: `${plainName} (external)`, standing: 'external', plainName }
    ])
  })

  it('falls back to the names when the people are malformed or past the bound', () => {
    const base = { scope: 'bot', limit: 200, names: ['Kelvin (guest)'] }
    expect(full({ ...base, people: [{ id: '', name: 'Kelvin' }] })?.people).toBeUndefined()
    expect(full({ ...base, people: 'Kelvin' })?.people).toBeUndefined()
    const tooMany = Array.from({ length: BOT_MAX_MEMBERS + 1 }, (_, i) => ({
      id: `U${i}`,
      name: 'n'
    }))
    expect(full({ ...base, people: tooMany })?.people).toBeUndefined()
    expect(full({ ...base, people: tooMany })?.names).toEqual(['Kelvin (guest)'])
  })

  it('drops only a bad standing inside a good list', () => {
    expect(
      full({
        scope: 'bot',
        limit: 200,
        names: ['Kelvin (guest)'],
        people: [{ id: 'U1', name: 'Kelvin (guest)', standing: 'owner', plainName: 'Kelvin' }]
      })?.people
    ).toEqual([{ id: 'U1', name: 'Kelvin (guest)', plainName: 'Kelvin' }])
  })

  it('leaves people out rather than send a list past the bound', () => {
    const members = Array.from({ length: BOT_MAX_MEMBERS }, (_, i) => person(`M${i}`))
    const added = Array.from({ length: BOT_MAX_MEMBERS + 1 }, (_, i) => person(`A${i}`))
    const plan = planBotMemberAdds(members, added)
    expect(!plan.ok && plan.full.people).toBeUndefined()
    expect(!plan.ok && plan.full.names).toHaveLength(BOT_MAX_MEMBERS + 1)
  })
})
