import { describe, expect, it } from 'vitest'
import { AutomationRunsOnSchema, effectiveRunsOn } from './automation-runs-on'

describe('effectiveRunsOn', () => {
  const bot = { runsOn: { on: 'pool=k8s' } }

  it('keeps a bot run that continues a chat on this computer, whatever is chosen', () => {
    expect(effectiveRunsOn({ runsOn: { on: 'vm-1' }, bot: { runsIn: 'chat' } }, bot)).toBeNull()
  })

  it('takes the automation’s own choice, else its bot’s, and never a bot’s for a project run', () => {
    expect(effectiveRunsOn({ runsOn: { on: 'vm-1' }, bot: { runsIn: 'new' } }, bot)).toEqual({
      on: 'vm-1'
    })
    expect(effectiveRunsOn({ bot: { runsIn: 'new' } }, bot)).toEqual({ on: 'pool=k8s' })
    expect(effectiveRunsOn({ runsOn: { on: 'local' }, bot: { runsIn: 'new' } }, bot)).toEqual({
      on: 'pool=k8s'
    })
    expect(effectiveRunsOn({ runsOn: null }, bot)).toBeNull()
  })
})

describe('AutomationRunsOnSchema', () => {
  it('accepts placement selectors and refuses what placement could not parse', () => {
    expect(AutomationRunsOnSchema.parse({ on: 'class=server', retries: 2 })).toEqual({
      on: 'class=server',
      retries: 2
    })
    expect(AutomationRunsOnSchema.safeParse({ on: '' }).success).toBe(false)
    expect(AutomationRunsOnSchema.safeParse({ on: ' vm-1' }).success).toBe(false)
    expect(AutomationRunsOnSchema.safeParse({ on: 'any', retries: 9 }).success).toBe(false)
  })
})
