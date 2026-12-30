import { describe, expect, it } from 'vitest'
import {
  nextBotHostMcpOverride,
  resolveBotHostMcpSetting,
  resolveBotHostMcpUiState,
  resolveHostMcpDefaultSwitch
} from './bot-host-mcp-setting'

describe('resolveBotHostMcpSetting', () => {
  it('defaults to disabled when host default is false or absent', () => {
    expect(resolveBotHostMcpSetting(undefined, undefined)).toEqual({
      enabled: false,
      source: 'default'
    })
    expect(resolveBotHostMcpSetting(undefined, false)).toEqual({
      enabled: false,
      source: 'default'
    })
    expect(resolveBotHostMcpSetting(true, false)).toEqual({
      enabled: true,
      source: 'bot'
    })
    expect(resolveBotHostMcpSetting(false, false)).toEqual({
      enabled: false,
      source: 'bot'
    })
  })

  it('enables unset bots via host default while letting explicit per-bot overrides win', () => {
    expect(resolveBotHostMcpSetting(undefined, true)).toEqual({
      enabled: true,
      source: 'hostDefault'
    })
    expect(resolveBotHostMcpSetting(false, true)).toEqual({
      enabled: false,
      source: 'bot'
    })
    expect(resolveBotHostMcpSetting(true, true)).toEqual({
      enabled: true,
      source: 'bot'
    })
  })
})

describe('resolveBotHostMcpUiState', () => {
  it('marks inherited enabled state as On for all bots without reset button', () => {
    expect(resolveBotHostMcpUiState(true, 'hostDefault')).toEqual({
      checked: true,
      source: 'hostDefault',
      inheritedFromHostDefault: true,
      statusKind: 'on-for-all-bots',
      canResetToDefault: false
    })
  })

  it('keeps explicit per-bot override status and reset available for both on and off overrides', () => {
    expect(resolveBotHostMcpUiState(false, 'bot')).toEqual({
      checked: false,
      source: 'bot',
      inheritedFromHostDefault: false,
      statusKind: 'off-for-bot',
      canResetToDefault: true
    })
    expect(resolveBotHostMcpUiState(true, 'bot')).toEqual({
      checked: true,
      source: 'bot',
      inheritedFromHostDefault: false,
      statusKind: 'on-for-bot',
      canResetToDefault: true
    })
  })

  it('stays quiet for unset default-off state and older hosts without source', () => {
    expect(resolveBotHostMcpUiState(false, 'default')).toEqual({
      checked: false,
      source: 'default',
      inheritedFromHostDefault: false,
      statusKind: null,
      canResetToDefault: false
    })
    // Older host that omits hostMcpServersSource
    expect(resolveBotHostMcpUiState(true, undefined)).toEqual({
      checked: true,
      source: 'bot',
      inheritedFromHostDefault: false,
      statusKind: null,
      canResetToDefault: false
    })
    expect(resolveBotHostMcpUiState(false, undefined)).toEqual({
      checked: false,
      source: 'default',
      inheritedFromHostDefault: false,
      statusKind: null,
      canResetToDefault: false
    })
  })

  it('computes explicit opt-in, opt-out, and reset transitions', () => {
    expect(nextBotHostMcpOverride({ kind: 'toggle', next: false })).toBe(false)
    expect(nextBotHostMcpOverride({ kind: 'toggle', next: true })).toBe(true)
    expect(nextBotHostMcpOverride({ kind: 'reset' })).toBeNull()
  })
})

describe('resolveHostMcpDefaultSwitch', () => {
  it('holds the acknowledged value steady until the host list prop catches up without flickering', () => {
    const hostId = 'local'
    // Idle before click: reflects enabled prop.
    expect(resolveHostMcpDefaultSwitch(null, hostId, false)).toEqual({
      checked: false,
      disabled: false
    })
    // In-flight save: shows target value and disables switch.
    expect(
      resolveHostMcpDefaultSwitch({ hostId, saving: true, acknowledged: null }, hostId, false)
    ).toEqual({
      checked: true,
      disabled: true
    })
    // RPC resolved with true while list refresh still reports enabled=false: stays true (no flicker) and unlocks.
    expect(
      resolveHostMcpDefaultSwitch({ hostId, saving: null, acknowledged: true }, hostId, false)
    ).toEqual({
      checked: true,
      disabled: false
    })
    // Switching hosts ignores state belonging to the previous host.
    expect(
      resolveHostMcpDefaultSwitch({ hostId, saving: null, acknowledged: true }, 'env:other', false)
    ).toEqual({
      checked: false,
      disabled: false
    })
  })
})
