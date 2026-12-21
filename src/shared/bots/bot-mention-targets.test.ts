import { describe, expect, it } from 'vitest'
import { doesBotNoticeAffectCatalog, doesBotNoticeAffectPurposes } from './bot-change-scope'
import {
  botMentionServer,
  botMentionServerHost,
  crossHostBotMentionToken,
  deriveBotMentionHostBadge,
  resolveBotMentionTargetHost,
  resolveCrossHostMentionSources
} from './bot-mention-targets'

describe('shared cross-host bot mention targets', () => {
  it('resolves hosts, tokens, badges, source dedup, and notice predicates', () => {
    const clients = new Map([
      ['local', 'i-mac'],
      ['runtime:wsl', 'i-wsl']
    ])
    const res = (a: string, m: { server?: string; client?: string }) =>
      resolveBotMentionTargetHost(a, clients, m, botMentionServerHost)
    const b = { id: 'b1', name: 'Devex' }
    expect(botMentionServer('local')).toBeNull()
    expect(botMentionServer('runtime:s1')).toBe('s1')
    expect(res('local', {})).toBe('local')
    expect(res('local', { server: 's1' })).toBe('runtime:s1')
    expect(res('runtime:s1', { client: 'i-wsl' })).toBe('runtime:wsl')
    expect(res('runtime:s1', { client: 'x' })).toBeNull()
    expect(crossHostBotMentionToken(b)).toBe('[Bot: Devex](bot:b1)')
    expect(crossHostBotMentionToken(b, { server: 'e1' })).toBe('[Bot: Devex](bot:b1@e1)')
    expect(crossHostBotMentionToken(b, { client: 'i-mac' })).toBe(
      '[Bot: Devex](bot:b1@client:i-mac)'
    )
    expect(deriveBotMentionHostBadge({ isRemoteHost: false, hostLabel: 'Mac' })).toBeNull()
    expect(
      deriveBotMentionHostBadge({ isRemoteHost: true, hostLabel: 'Linux', hostOffline: true })
    ).toEqual({ label: 'Linux', offline: true })

    const s = (hostKey: string, installationId: string, hostLabel: string, offline = false) => ({
      hostKey,
      installationId,
      hostLabel,
      offline
    })
    expect(
      resolveCrossHostMentionSources({
        activeHostKey: 'mac\nlocal',
        activeInstallationId: 'i-mac',
        serverSources: [
          s('mac\nlocal', 'i-mac', 'Self'),
          s('mac\nruntime:s1', 'i-s1', 'S1'),
          s('mac\nruntime:dup', 'i-s1', 'Dup')
        ],
        clientSources: [s('twin\nlocal', 'i-mac', 'Twin'), s('lin\nlocal', 'i-lin', 'Linux', true)]
      }).map((e) => [e.hostKey, e.hostLabel, e.offline])
    ).toEqual([
      ['mac\nruntime:s1', 'S1', false],
      ['lin\nlocal', 'Linux', true]
    ])

    expect(doesBotNoticeAffectCatalog(undefined)).toBe(true)
    expect(doesBotNoticeAffectCatalog({ kinds: ['automations'] })).toBe(true)
    expect(doesBotNoticeAffectCatalog({ kinds: ['status', 'items'] })).toBe(false)
    expect(doesBotNoticeAffectPurposes(undefined)).toBe(true)
    expect(doesBotNoticeAffectPurposes({})).toBe(true)
    expect(doesBotNoticeAffectPurposes({ kinds: [] })).toBe(false)
    expect(doesBotNoticeAffectPurposes({ kinds: ['bot'] })).toBe(true)
    expect(doesBotNoticeAffectPurposes({ kinds: ['settings'] })).toBe(true)
    expect(doesBotNoticeAffectPurposes({ kinds: ['automations'] })).toBe(false)
    expect(doesBotNoticeAffectPurposes({ kinds: ['status', 'groups', 'access'] })).toBe(false)
  })
})
