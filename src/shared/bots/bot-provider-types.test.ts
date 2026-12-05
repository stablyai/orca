import { describe, expect, it } from 'vitest'
import {
  BotExecutionConfigSchema,
  ProviderConfigSchema,
  isBotAgentCompatibleWithProvider,
  normalizeBotExecutionConfig,
  validateProviderBaseUrl
} from './bot-provider-types'
import { BotSchema } from './bot-record-schemas'
import { normalizePersistedBots } from '../bot-types'

describe('bot-provider-types (A01, A06, A11)', () => {
  it('defaults legacy bots without execution config to host_default (A01, A11)', () => {
    expect(normalizeBotExecutionConfig(undefined)).toEqual({ authMode: 'host_default' })
    expect(normalizeBotExecutionConfig({ authMode: 'host_default' })).toEqual({
      authMode: 'host_default'
    })
  })

  it('parses valid provider execution config and keeps BotSchema backwards compatible (A11)', () => {
    const execution = BotExecutionConfigSchema.parse({
      authMode: 'provider',
      providerId: 'prov-anthropic-team',
      modelOverride: 'claude-sonnet-4-5'
    })
    expect(execution).toEqual({
      authMode: 'provider',
      providerId: 'prov-anthropic-team',
      modelOverride: 'claude-sonnet-4-5'
    })

    const legacyBot = BotSchema.parse({
      id: 'bot-legacy-1',
      name: 'Legacy Bot',
      hostId: 'local',
      folder: 'legacy-bot',
      folderWorkspaceId: 'fw-1',
      agent: 'claude',
      avatar: null,
      paused: false,
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      members: [],
      slack: null,
      createdAt: 1700000000000,
      updatedAt: 1700000000000
    })
    expect(legacyBot.execution).toBeUndefined()
    expect(normalizeBotExecutionConfig(legacyBot.execution)).toEqual({ authMode: 'host_default' })
  })

  it('preserves entire bot record as provider_invalid instead of dropping it or reverting to host_default on invalid execution (R5)', () => {
    const baseBot = {
      id: 'bot-r5-1',
      name: 'Important Team Bot',
      hostId: 'local' as const,
      folder: 'important-team-bot',
      folderWorkspaceId: 'fw-r5',
      agent: 'claude' as const,
      avatar: null,
      paused: false,
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      members: [{ id: 'U12345', name: 'Alice', source: 'slack', workspaceId: 'T999' }],
      slack: { appId: 'A111', teamId: 'T999' },
      slackApps: [{ appId: 'A111', teamId: 'T999' }],
      chatSessionId: 'sess-existing-home',
      createdAt: 1700000000000,
      updatedAt: 1700000000000
    }

    const malformedExecutions: unknown[] = [
      { authMode: 'provider' },
      { authMode: 'provider', providerId: '' },
      { authMode: 'unknown_mode', providerId: 'prov-1' },
      { authMode: 'provider', providerId: 'prov-1', extraField: true },
      'corrupt-string'
    ]

    for (const badExecution of malformedExecutions) {
      // Direct RPC/API schema still rejects malformed execution configs
      expect(BotExecutionConfigSchema.safeParse(badExecution).success).toBe(false)

      // Persisted bot load preserves the full bot record and marks execution as provider_invalid
      const loaded = normalizePersistedBots([{ ...baseBot, execution: badExecution }])
      expect(loaded).toHaveLength(1)
      const [bot] = loaded
      expect(bot!.id).toBe('bot-r5-1')
      expect(bot!.name).toBe('Important Team Bot')
      expect(bot!.members).toEqual(baseBot.members)
      expect(bot!.slack).toEqual(baseBot.slack)
      expect(bot!.folder).toBe('important-team-bot')
      expect(bot!.folderWorkspaceId).toBe('fw-r5')
      expect(bot!.chatSessionId).toBe('sess-existing-home')
      expect(bot!.execution?.authMode).toBe('provider_invalid')
      expect(normalizeBotExecutionConfig(bot!.execution).authMode).toBe('provider_invalid')

      // Survives subsequent save/reload round-trip without turning into host_default or dropping
      const reloaded = normalizePersistedBots(JSON.parse(JSON.stringify(loaded)))
      expect(reloaded).toEqual(loaded)
    }
  })

  it('preserves sanitized rawExecution (keeping providerId/modelOverride without secrets) on provider_invalid across round-trips (N7)', () => {
    const baseBot = {
      id: 'bot-n7-1',
      name: 'Repairable Bot',
      hostId: 'local' as const,
      folder: 'repairable-bot',
      folderWorkspaceId: 'fw-n7',
      agent: 'claude' as const,
      avatar: null,
      paused: false,
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      members: [],
      slack: null,
      createdAt: 1700000000000,
      updatedAt: 1700000000000
    }

    const withBadModel = normalizePersistedBots([
      {
        ...baseBot,
        execution: {
          authMode: 'provider',
          providerId: 'prov-team-alpha',
          modelOverride: 'claude-bad\nmodel'
        }
      }
    ])[0]!
    expect(withBadModel.execution?.authMode).toBe('provider_invalid')
    if (withBadModel.execution?.authMode !== 'provider_invalid') {
      throw new Error('Expected provider_invalid')
    }
    expect(withBadModel.execution.rawExecution).toEqual({
      authMode: 'provider',
      providerId: 'prov-team-alpha',
      modelOverride: 'claude-bad\nmodel'
    })
    expect(normalizeBotExecutionConfig(withBadModel.execution)).toEqual(withBadModel.execution)
    const reloaded = normalizePersistedBots(JSON.parse(JSON.stringify([withBadModel])))[0]!
    expect(reloaded.execution).toEqual(withBadModel.execution)

    // Accidental secret-like fields or embedded key patterns must never be retained in rawExecution
    const withAccidentalSecret = normalizePersistedBots([
      {
        ...baseBot,
        execution: {
          authMode: 'provider',
          providerId: 'prov-team-beta',
          apiKey: 'sk-ant-api03-SHOULDNOTPERSIST1234',
          secret: 'super-secret-value',
          extraNote: 'uses sk-ant-api03-INLINEKEY99999999'
        }
      }
    ])[0]!
    expect(withAccidentalSecret.execution?.authMode).toBe('provider_invalid')
    const serialized = JSON.stringify(withAccidentalSecret.execution)
    expect(serialized).toContain('prov-team-beta')
    expect(serialized).not.toContain('SHOULDNOTPERSIST')
    expect(serialized).not.toContain('super-secret-value')
    expect(serialized).not.toContain('INLINEKEY99999999')
  })

  it('rejects raw apiKey fields on ProviderConfigSchema so secrets never live in config (A09)', () => {
    const result = ProviderConfigSchema.safeParse({
      id: 'prov-1',
      displayName: 'Anthropic Official',
      adapter: 'claude',
      protocol: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com',
      defaultModel: 'claude-sonnet-4-5',
      credentialRef: 'cred_ref_01',
      configVersion: 1,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      apiKey: 'sk-ant-should-be-rejected'
    })
    expect(result.success).toBe(false)
  })

  it('validates Base URL: enforces HTTPS for remote hosts, allows loopback HTTP, rejects embedded credentials (A06)', () => {
    expect(validateProviderBaseUrl('https://api.anthropic.com/')).toEqual({
      ok: true,
      normalizedUrl: 'https://api.anthropic.com'
    })
    expect(validateProviderBaseUrl('http://localhost:8080/v1/')).toEqual({
      ok: true,
      normalizedUrl: 'http://localhost:8080'
    })
    expect(validateProviderBaseUrl('https://gateway.example/anthropic/v1')).toEqual({
      ok: true,
      normalizedUrl: 'https://gateway.example/anthropic'
    })
    expect(validateProviderBaseUrl('http://127.0.0.1:4312')).toEqual({
      ok: true,
      normalizedUrl: 'http://127.0.0.1:4312'
    })
    expect(validateProviderBaseUrl('http://[::1]:4312')).toEqual({
      ok: true,
      normalizedUrl: 'http://[::1]:4312'
    })

    expect(validateProviderBaseUrl('http://api.example.com').ok).toBe(false)
    expect(validateProviderBaseUrl('ftp://api.example.com').ok).toBe(false)
    expect(validateProviderBaseUrl('https://user:secret@api.example.com').ok).toBe(false)
    expect(validateProviderBaseUrl('https://api.example.com?api_key=abc').ok).toBe(false)
    expect(validateProviderBaseUrl('not-a-url').ok).toBe(false)
  })

  it('checks agent and provider adapter compatibility', () => {
    expect(isBotAgentCompatibleWithProvider('claude', 'claude')).toBe(true)
    expect(isBotAgentCompatibleWithProvider('codex', 'claude')).toBe(false)
  })
})
