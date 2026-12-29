import { describe, expect, it } from 'vitest'
import {
  nextBotHostMcpOverride,
  resolveBotHostMcpSetting,
  resolveBotHostMcpUiState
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
    expect(resolveBotHostMcpUiState(true, 'hostDefault', true)).toEqual({
      checked: true,
      source: 'hostDefault',
      inheritedFromHostDefault: true,
      statusKind: 'on-for-all-bots',
      canResetToDefault: false
    })
  })

  it('shows explicit per-bot opt-out and opt-in overrides with reset when host default is on', () => {
    expect(resolveBotHostMcpUiState(false, 'bot', true)).toEqual({
      checked: false,
      source: 'bot',
      inheritedFromHostDefault: false,
      statusKind: 'off-for-bot',
      canResetToDefault: true
    })
    expect(resolveBotHostMcpUiState(true, 'bot', true)).toEqual({
      checked: true,
      source: 'bot',
      inheritedFromHostDefault: false,
      statusKind: 'on-for-bot',
      canResetToDefault: true
    })
  })

  it('stays quiet for standard off/on states when host default is off, and handles older hosts', () => {
    expect(resolveBotHostMcpUiState(false, 'default', false)).toEqual({
      checked: false,
      source: 'default',
      inheritedFromHostDefault: false,
      statusKind: null,
      canResetToDefault: false
    })
    expect(resolveBotHostMcpUiState(true, 'bot', false)).toEqual({
      checked: true,
      source: 'bot',
      inheritedFromHostDefault: false,
      statusKind: null,
      canResetToDefault: false
    })
    expect(resolveBotHostMcpUiState(false, 'bot', false)).toEqual({
      checked: false,
      source: 'bot',
      inheritedFromHostDefault: false,
      statusKind: 'off-for-bot',
      canResetToDefault: true
    })
    // Older host that omits hostMcpServersSource
    expect(resolveBotHostMcpUiState(true, undefined, undefined)).toEqual({
      checked: true,
      source: 'bot',
      inheritedFromHostDefault: false,
      statusKind: null,
      canResetToDefault: false
    })
    expect(resolveBotHostMcpUiState(false, undefined, undefined)).toEqual({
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
