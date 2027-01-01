import { describe, expect, it } from 'vitest'
import { automationLaunchInputs, patchAutomationChoices } from './automation-launch-choices'
import { AutomationCanonicalLaunchSetup } from '../../rpc-contract/automations/automation-params'

describe("an automation's Don't ask permission", () => {
  it('is accepted by the canonical launch setup schema', () => {
    expect(
      AutomationCanonicalLaunchSetup.safeParse({
        launchPreferences: { permissionMode: 'dont-ask' }
      }).success
    ).toBe(true)
  })

  it("keeps Don't ask for a Claude automation and falls back to Ask for Codex", () => {
    const setup = { launchPreferences: { permissionMode: 'dont-ask' as const } }
    expect(automationLaunchInputs('claude', setup).chatSessionOptions).toMatchObject({
      permissionMode: 'dont-ask'
    })
    expect(automationLaunchInputs('codex', setup).chatSessionOptions).toMatchObject({
      permissionMode: 'ask'
    })
  })

  it("patches Don't ask into the automation and clears it on default", () => {
    const picked = patchAutomationChoices('claude', {}, { permissionMode: 'dont-ask' })
    expect(picked.launchPreferences?.permissionMode).toBe('dont-ask')
    const cleared = patchAutomationChoices('claude', picked, { permissionMode: 'default' })
    expect(cleared.launchPreferences?.permissionMode).toBeUndefined()
  })
})
