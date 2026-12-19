import { describe, expect, it } from 'vitest'
import {
  automationsPastTriggerCap,
  automationsPastTriggerCapAfterCreate,
  AUTOMATION_CAP_NAME_COLLATION
} from './automation-trigger-cap'
import { CONNECTOR_CLIENT_LIMITS } from '../connectors/connector-client-limits'

const rule = (id: string) => ({ id, source: 'github' as const, event: 'review' as const })

const carrier = (id: string, name: string, rules: number, enabled = true) => ({
  id,
  name,
  enabled,
  bot: { botId: 'bot-1', runsIn: 'chat' as const, resultsTo: 'thread' as const },
  on: Array.from({ length: rules }, (_, index) => rule(`${id}-${index}`))
})

describe('automationsPastTriggerCap', () => {
  const cap = CONNECTOR_CLIENT_LIMITS.maxHelloTriggers

  it('marks nothing when every rule fits the cap', () => {
    const automations = [carrier('a', 'alpha', 60), carrier('b', 'beta', 40)]
    expect(automationsPastTriggerCap(automations)).toEqual(new Set())
  })

  it('drops the rules of an automation named after the cap runs out', () => {
    const early = carrier('early', 'aaa', cap)
    const late = carrier('late', 'zzz', 4)
    expect(automationsPastTriggerCap([late, early])).toEqual(new Set([late]))
  })

  it('charges the cap in name order, the hello order, whatever the input order is', () => {
    const zzz = carrier('zzz', 'zzz', cap)
    const aaa = carrier('aaa', 'aaa', 2)
    expect(automationsPastTriggerCap([aaa, zzz])).toEqual(new Set([zzz]))
    expect(automationsPastTriggerCap([zzz, aaa])).toEqual(new Set([zzz]))
  })

  it('splits an automation only when some of its rules pass the cap', () => {
    const fills = cap - 3
    const straddler = carrier('s', 'mmm', 5)
    expect(automationsPastTriggerCap([carrier('f', 'aaa', fills), straddler])).toEqual(
      new Set([straddler])
    )
  })

  it('ignores a disabled automation: the hello lists none of its rules', () => {
    const early = carrier('early', 'aaa', cap)
    const off = carrier('off', 'zzz', 10, false)
    expect(automationsPastTriggerCap([early, off])).toEqual(new Set())
  })

  it('ignores a non-bot automation: it has no connector rules at all', () => {
    const scheduled = {
      id: 's',
      name: 'aaa',
      enabled: true,
      on: Array.from({ length: cap + 1 }, (_, index) => rule(`s-${index}`))
    }
    const late = carrier('late', 'zzz', 1)
    expect(automationsPastTriggerCap([scheduled, late])).toEqual(new Set())
  })

  it('ignores Google rules: they never enter the hello', () => {
    const google = {
      id: 'g',
      name: 'aaa',
      enabled: true,
      bot: { botId: 'bot-1', runsIn: 'chat' as const, resultsTo: 'thread' as const },
      on: Array.from({ length: cap + 3 }, (_, index) => ({
        id: `g-${index}`,
        source: 'gmail' as const,
        event: 'new_email' as const
      }))
    }
    const late = carrier('late', 'zzz', 1)
    expect(automationsPastTriggerCap([google, late])).toEqual(new Set())
  })

  it('keys by identity, so same-named automations are told apart', () => {
    const first = carrier('a1', 'same', cap)
    const second = carrier('a2', 'same', 3)
    expect(automationsPastTriggerCap([first, second])).toEqual(new Set([second]))
  })

  it('pins the shared cap collation, the one the hello producer must sort by too', () => {
    expect(AUTOMATION_CAP_NAME_COLLATION).toBe('en')
  })

  it('charges an ä name group before a z rule under an en collation whatever the process locale is', () => {
    // Under an sv default this same input re-sorts to zrule first, which would charge zrule's cap
    // rules first and mark äzzzz instead — the wrong automation — when the CLI's collation
    // differed from the runtime's (CodeRabbit probe, #70213). The en collation charges äzzzz's
    // 4 rules first, so the cap-filled zrule is the one past the cap.
    const zFirst = carrier('z', 'zrule', cap)
    const lateDiacritics = carrier('late', 'äzzzz', 4)
    expect(automationsPastTriggerCap([lateDiacritics, zFirst])).toEqual(new Set([zFirst]))
    expect(automationsPastTriggerCap([zFirst, lateDiacritics])).toEqual(new Set([zFirst]))
  })

  it('sorts names with the same explicit collation the producer uses, so both ends agree', () => {
    const names = ['äbara', 'äzzzz', 'zrule']
    const enOrder = [...names].sort((left, right) =>
      left.localeCompare(right, AUTOMATION_CAP_NAME_COLLATION)
    )
    expect(enOrder).toEqual(['äbara', 'äzzzz', 'zrule'])
    // The producer's order under this collation differs from a sv default, the bug's other half.
    expect([...names].sort((left, right) => left.localeCompare(right, 'sv'))).toEqual([
      'zrule',
      'äbara',
      'äzzzz'
    ])
  })
})

describe('automationsPastTriggerCapAfterCreate', () => {
  const cap = CONNECTOR_CLIENT_LIMITS.maxHelloTriggers

  it('names an existing automation the create displaces, though the create itself fits', () => {
    const quarter = cap / 4
    const full = [
      carrier('f1', 'aaa1', quarter),
      carrier('f2', 'aaa2', quarter),
      carrier('f3', 'aaa3', quarter),
      carrier('f4', 'aaa4', quarter)
    ]
    const create = carrier('new', '000', 1)
    const newly = automationsPastTriggerCapAfterCreate([create, ...full], create)
    expect(newly.has(create)).toBe(false)
    expect(newly).toEqual(new Set([full[3]]))
  })

  it('still names the created automation when its own rules pass the cap', () => {
    const fills = carrier('f', 'aaa', cap)
    const create = carrier('new', 'zzz', 2)
    expect(automationsPastTriggerCapAfterCreate([fills, create], create)).toEqual(new Set([create]))
  })

  it('names nothing when the create fits and nothing is displaced', () => {
    const fills = carrier('f', 'aaa', cap - 1)
    const create = carrier('new', 'mmm', 1)
    expect(automationsPastTriggerCapAfterCreate([fills, create], create)).toEqual(new Set())
  })

  it('reports the created automation when no budget is left, without re-reporting an already-past one', () => {
    const full = carrier('f', 'aaa', cap)
    const late = carrier('late', 'zzz', 3)
    const create = carrier('new', 'mmm', 1)
    const newly = automationsPastTriggerCapAfterCreate([full, late, create], create)
    expect(newly).toEqual(new Set([create]))
    expect(newly.has(late)).toBe(false)
  })

  it('charges by identity: a same-named earlier automation already past is not re-reported', () => {
    const first = carrier('a1', 'same', cap)
    const second = carrier('a2', 'same', 2)
    const newly = automationsPastTriggerCapAfterCreate([first, second], second)
    expect(newly).toEqual(new Set([second]))
    expect(newly.has(first)).toBe(false)
  })
})
