import { describe, expect, it } from 'vitest'
import {
  BotExecutionConfigSchema,
  ProviderConfigSchema,
  isBotAgentCompatibleWithProvider,
  normalizeBotExecutionConfig,
  validateProviderBaseUrl
} from './bot-provider-types'
import { BotSchema } from './bot-record-schemas'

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

  it('rejects malformed or incomplete execution config on BotSchema instead of silently normalizing to host_default (H2)', () => {
    const baseBot = {
      id: 'bot-h2-1',
      name: 'Provider Bot',
      hostId: 'local' as const,
      folder: 'provider-bot',
      folderWorkspaceId: 'fw-h2',
      agent: 'claude' as const,
      avatar: null,
      paused: false,
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      members: [],
      slack: null,
      createdAt: 1700000000000,
      updatedAt: 1700000000000
    }

    // authMode=provider without providerId must fail schema parse, never become undefined/host_default
    expect(
      BotSchema.safeParse({
        ...baseBot,
        execution: { authMode: 'provider' }
      }).success
    ).toBe(false)

    // Empty providerId must fail schema parse
    expect(
      BotSchema.safeParse({
        ...baseBot,
        execution: { authMode: 'provider', providerId: '' }
      }).success
    ).toBe(false)

    // Invalid authMode or unknown extra fields must fail schema parse
    expect(
      BotSchema.safeParse({
        ...baseBot,
        execution: { authMode: 'unknown_mode', providerId: 'prov-1' }
      }).success
    ).toBe(false)
    expect(
      BotSchema.safeParse({
        ...baseBot,
        execution: { authMode: 'provider', providerId: 'prov-1', extraField: true }
      }).success
    ).toBe(false)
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
      normalizedUrl: 'http://localhost:8080/v1'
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
