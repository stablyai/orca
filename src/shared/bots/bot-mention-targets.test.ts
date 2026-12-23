import { describe, expect, it } from 'vitest'
import { doesBotNoticeAffectCatalog, doesBotNoticeAffectPurposes } from './bot-change-scope'
import {
  BOT_HOME_CHAT_TARGET,
  botChatIdLabel,
  botMentionContext,
  botMentionLabel,
  botMentionToken,
  botMentionTokens
} from './bot-mention-context'
import {
  botMentionServer,
  botMentionServerHost,
  createScopedBotLookup,
  crossHostBotMentionToken,
  deriveBotMentionHostBadge,
  orderActiveHostMentionBots,
  resolveBotMentionTargetHost,
  resolveCrossHostMentionSources
} from './bot-mention-targets'
import { resolvePairedServerClients, type PairedServerHostRead } from './paired-server-host-match'
import {
  isExplicitMentionFilePathQuery,
  nativeChatRoomNameMatches,
  rankNativeChatRoomMembers
} from '../native-chat/input/native-chat-room-mentions'

describe('shared cross-host bot mention targets', () => {
  it('reads back the host id of a bot picked on a WSL host', () => {
    const bot = { id: 'b1', name: 'Devex' }
    const relayed = 'relayed-wsl:env1:wsl%3Aubuntu-22.04'
    expect(crossHostBotMentionToken(bot, { server: 'wsl:ubuntu-22.04' })).toBe(
      '[Bot: Devex](bot:b1@wsl%3Aubuntu-22.04)'
    )
    for (const server of ['wsl:ubuntu-22.04', 'wsl:my (old) distro', relayed]) {
      expect(botMentionTokens(crossHostBotMentionToken(bot, { server }))).toEqual([
        { name: 'Devex', id: 'b1', server }
      ])
    }
    expect(botMentionTokens('[Bot: Devex](bot:b1@%FF)')).toEqual([])
  })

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

  it('orders active host bots self-first, resolves scoped pills without cross-host leaks, and resolves paired server clients', () => {
    const bots = [{ id: 'a' }, { id: 'self' }, { id: 'b' }]
    expect(orderActiveHostMentionBots(bots, 'self', true).map((b) => b.id)).toEqual([
      'self',
      'a',
      'b'
    ])
    expect(orderActiveHostMentionBots(bots, 'self', false).map((b) => b.id)).toEqual(['a', 'b'])
    expect(orderActiveHostMentionBots(bots, null, true).map((b) => b.id)).toEqual([
      'a',
      'self',
      'b'
    ])

    const lookup = createScopedBotLookup(new Map([['shared', { id: 'shared', host: 'local' }]]), [
      { server: 'srv-1', byId: new Map([['shared', { id: 'shared', host: 'srv-1' }]]) },
      { client: 'inst-2', byId: new Map([['shared', { id: 'shared', host: 'client-2' }]]) }
    ])
    expect(lookup('shared')?.host).toBe('local')
    expect(lookup('shared', 'srv-1')?.host).toBe('srv-1')
    expect(lookup('shared', undefined, 'inst-2')?.host).toBe('client-2')
    expect(lookup('missing')).toBeUndefined()
    expect(lookup('shared', 'srv-missing')).toBeUndefined()
    expect(lookup('shared', undefined, 'inst-missing')).toBeUndefined()

    const reads = new Map<string, PairedServerHostRead>([
      [
        'local',
        {
          installationId: 'inst-mac',
          servers: [
            {
              environmentId: 'env-s1',
              serverName: 'S1',
              serverKey: 'key-s1',
              access: 'allowed',
              supported: true
            }
          ]
        }
      ],
      [
        'runtime:wsl',
        {
          installationId: 'inst-wsl',
          servers: [
            {
              environmentId: 'env-wsl-s1',
              serverName: 'S1',
              serverKey: 'key-s1',
              access: 'allowed',
              supported: true
            }
          ]
        }
      ]
    ])
    expect([
      ...resolvePairedServerClients({
        reads,
        serverHostId: 'runtime:env-s1',
        localHostId: 'local',
        environmentId: 'env-s1'
      })
    ]).toEqual([
      ['local', 'inst-mac'],
      ['runtime:wsl', 'inst-wsl']
    ])
    expect([
      ...resolvePairedServerClients({
        reads,
        serverHostId: 'runtime:env-s1',
        localHostId: 'local',
        environmentId: null,
        directServerKey: 'key-s1'
      })
    ]).toEqual([
      ['local', 'inst-mac'],
      ['runtime:wsl', 'inst-wsl']
    ])
  })

  it('ranks cached room members with paused detail fallback and classifies explicit file-path queries', () => {
    const members = [
      { name: 'Eng - Neil', key: 'h1\0eng-dash', recentKey: 'h1\0eng-dash' },
      { name: 'Eng-Neil', key: 'h2\0eng-hyph', recentKey: 'h2\0eng-hyph' },
      {
        name: 'Paused Helper',
        key: 'h1\0paused',
        recentKey: 'h1\0paused',
        detail: 'Paused helper',
        unavailable: 'paused'
      },
      { name: 'Delta', key: 'h2\0delta', recentKey: 'h2\0delta', detail: 'Handles paused jobs' }
    ]
    expect(rankNativeChatRoomMembers(members, 'eng-neil').matches.map((m) => m.value)).toEqual([
      'h2\0eng-hyph',
      'h1\0eng-dash'
    ])
    // Paused name match does not hide pickable detail matches and never duplicates itself.
    expect(rankNativeChatRoomMembers(members, 'paused').matches.map((m) => m.value)).toEqual([
      'h2\0delta',
      'h1\0paused'
    ])
    expect(nativeChatRoomNameMatches(members, 'eng ')).toBe(true)
    expect(nativeChatRoomNameMatches(members, 'delta ')).toBe(false)

    expect(isExplicitMentionFilePathQuery('/')).toBe(true)
    expect(isExplicitMentionFilePathQuery('./src')).toBe(true)
    expect(isExplicitMentionFilePathQuery('../pkg')).toBe(true)
    expect(isExplicitMentionFilePathQuery('\\win')).toBe(true)
    expect(isExplicitMentionFilePathQuery('UI/UX')).toBe(false)
    expect(isExplicitMentionFilePathQuery('Eng B')).toBe(false)
  })

  it.each([5, 50])(
    'keeps a stable empty map across %i unrelated pairing publications until a supported pairing arrives',
    (count) => {
      const target = (supported: boolean, access: 'allowed' | null = null) => ({
        environmentId: 'env-s1',
        serverName: 'S1',
        serverKey: 'key-s1',
        access,
        supported
      })
      let reads = new Map<string, PairedServerHostRead>()
      const query = () =>
        resolvePairedServerClients({
          reads,
          serverHostId: 'runtime:env-s1',
          localHostId: 'local',
          environmentId: 'env-s1'
        })
      const initial = query()
      expect(initial.size).toBe(0)

      let prev = initial
      let identityChanges = 0
      for (let i = 1; i <= count; i++) {
        reads = new Map(reads)
        reads.set(`runtime:h${i}`, { installationId: `inst-${i}`, servers: [] })
        if (i === 1) {
          reads.set('local', { installationId: 'inst-local', servers: [target(false)] })
        }
        const next = query()
        if (next !== prev) {
          identityChanges += 1
        }
        prev = next
      }
      expect(identityChanges).toBe(0)
      expect(prev).toBe(initial)

      // Resolved key with zero matching clients also keeps the stable empty reference.
      reads = new Map([['local', { installationId: null, servers: [target(true, 'allowed')] }]])
      expect(query()).toBe(initial)

      // Once a supported pairing for the target server arrives, matched clients are returned.
      reads = new Map([
        ['local', { installationId: 'inst-local', servers: [target(true, 'allowed')] }]
      ])
      const matched = query()
      expect(matched).not.toBe(initial)
      expect([...matched]).toEqual([['local', 'inst-local']])
    }
  )

  it('round-trips the explicit home chat mention sentinel and renders its label and context', () => {
    const bot = { id: 'bot-docs', name: 'Docs' }
    const token = botMentionToken(bot, BOT_HOME_CHAT_TARGET)
    expect(token).toBe('[Bot: Docs](bot-chat:bot-docs/home)')
    expect(botMentionTokens(token)).toEqual([{ name: 'Docs', id: 'bot-docs', chatId: 'home' }])
    expect(botChatIdLabel(BOT_HOME_CHAT_TARGET)).toBe('Home Chat')
    expect(botMentionLabel({ name: 'Docs', chatId: BOT_HOME_CHAT_TARGET })).toBe(
      '@Docs › Home Chat'
    )
    expect(
      botMentionContext([
        {
          id: bot.id,
          name: bot.name,
          purpose: 'Maintains documentation',
          chat: { id: BOT_HOME_CHAT_TARGET, title: 'Home Chat' }
        }
      ])
    ).toContain('--chat home')
  })
})
