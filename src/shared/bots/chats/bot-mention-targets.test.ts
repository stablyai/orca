import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import {
  collidingBotMentionNames,
  crossHostBotMentionToken,
  resolveCrossHostBotMentionTarget,
  resolvePairedServerMentionHost,
  selectRemoteMentionBots,
  shouldShowBotMentionChipHost
} from './bot-mention-targets'
import {
  outboundServersOfHost,
  resolvePairedServerClients,
  verifiedOneWayOutboundServers,
  type PairedServerHostRead
} from '../hosts/paired-server-host-match'

describe('shared cross-host bot mention targets', () => {
  it('detects cross-host mention name collisions once and checks chip host visibility in O(1)', () => {
    const noCollisionA = collidingBotMentionNames([
      { name: 'Eng Bot', hostKey: 'local' },
      { name: 'Mobile bot', hostKey: 'runtime:work-mac' }
    ])
    const noCollisionB = collidingBotMentionNames([
      { name: 'Eng Bot', hostKey: 'local' },
      { name: 'eng bot', hostKey: 'local' }
    ])
    expect(noCollisionA.size).toBe(0)
    expect(noCollisionB).toBe(noCollisionA)
    expect(shouldShowBotMentionChipHost('Mobile bot', true, noCollisionA)).toBe(false)
    expect(shouldShowBotMentionChipHost('Eng Bot', true, noCollisionB)).toBe(false)

    // Local + remote with same name (case/whitespace-insensitive): show on remote only, never local.
    const localAndRemote = collidingBotMentionNames([
      { name: ' Eng Bot ', hostKey: 'local' },
      { name: 'eng bot', hostKey: 'runtime:work-mac' },
      { name: 'Design bot', hostKey: 'runtime:work-mac' }
    ])
    expect([...localAndRemote]).toEqual(['eng bot'])
    expect(shouldShowBotMentionChipHost('Eng Bot', true, localAndRemote)).toBe(true)
    expect(shouldShowBotMentionChipHost('  ENG BOT  ', true, localAndRemote)).toBe(true)
    expect(shouldShowBotMentionChipHost('Eng Bot', false, localAndRemote)).toBe(false)
    expect(shouldShowBotMentionChipHost('Design bot', true, localAndRemote)).toBe(false)

    // Two distinct remote hosts sharing a name (no local bot with that name): show on both remotes.
    const twoRemotes = collidingBotMentionNames([
      { name: 'Release Bot', hostKey: 'runtime:west-01' },
      { name: 'Release Bot', hostKey: 'runtime:west-02' },
      { name: '   ', hostKey: 'runtime:west-01' },
      { name: '   ', hostKey: 'runtime:west-02' }
    ])
    expect([...twoRemotes]).toEqual(['release bot'])
    expect(shouldShowBotMentionChipHost('Release Bot', true, twoRemotes)).toBe(true)
    expect(shouldShowBotMentionChipHost('   ', true, twoRemotes)).toBe(false)
    expect(shouldShowBotMentionChipHost('Release Bot', true, undefined)).toBe(false)
  })

  const DESKTOP_ENV_A = 'desktop-env-a'
  const DESKTOP_ENV_B = 'desktop-env-b'
  const DESKTOP_ENV_C = 'desktop-env-c'
  const SERVER_A_ENV_FOR_B = 'srv-a-env-b'
  const HOST_A: ExecutionHostId = toRuntimeExecutionHostId(DESKTOP_ENV_A)
  const HOST_B: ExecutionHostId = toRuntimeExecutionHostId(DESKTOP_ENV_B)
  const HOST_C: ExecutionHostId = toRuntimeExecutionHostId(DESKTOP_ENV_C)
  const INSTALL_DESKTOP = 'inst-desktop'
  const INSTALL_B = 'inst-server-b'

  type TestBot = { id: string; name: string; hostId: ExecutionHostId }
  const botLocal: TestBot = { id: 'bot-local', name: 'LocalBot', hostId: LOCAL_EXECUTION_HOST_ID }
  const botA: TestBot = { id: 'bot-a', name: 'Eng Bot', hostId: HOST_A }
  const botB: TestBot = { id: 'bot-b', name: 'Eng Bot', hostId: HOST_B }
  const botC: TestBot = { id: 'bot-c', name: 'BotC', hostId: HOST_C }
  const catalog: readonly TestBot[] = [botLocal, botA, botB, botC]

  it('includes one-way outbound Server B bots on Server A, emits Server A env id, and resolves target host and name collisions', () => {
    const clientHosts = new Map<ExecutionHostId, string>([
      [LOCAL_EXECUTION_HOST_ID, INSTALL_DESKTOP]
    ])
    const outboundServers = new Map<ExecutionHostId, string>([[HOST_B, SERVER_A_ENV_FOR_B]])

    const remote = selectRemoteMentionBots({
      bots: catalog,
      activeHost: HOST_A,
      localHostId: LOCAL_EXECUTION_HOST_ID,
      clientHosts,
      outboundServers
    })
    expect(remote.map((bot) => bot.id)).toEqual(['bot-local', 'bot-b'])

    const targetB = resolveCrossHostBotMentionTarget({
      activeHost: HOST_A,
      localHostId: LOCAL_EXECUTION_HOST_ID,
      targetHostId: HOST_B,
      clientHosts,
      outboundServers
    })
    expect(targetB).toEqual({ server: SERVER_A_ENV_FOR_B })
    expect(crossHostBotMentionToken(botB, targetB ?? undefined)).toBe(
      `[Bot: Eng Bot](bot:bot-b@${SERVER_A_ENV_FOR_B})`
    )

    expect(
      resolvePairedServerMentionHost({
        activeHost: HOST_A,
        localHostId: LOCAL_EXECUTION_HOST_ID,
        clientHosts,
        outboundServers,
        mention: { server: SERVER_A_ENV_FOR_B }
      })
    ).toBe(HOST_B)

    // Unpaired Server C and unknown server ids return null (never falsely missing).
    expect(
      resolveCrossHostBotMentionTarget({
        activeHost: HOST_A,
        localHostId: LOCAL_EXECUTION_HOST_ID,
        targetHostId: HOST_C,
        clientHosts,
        outboundServers
      })
    ).toBeNull()
    expect(
      resolvePairedServerMentionHost({
        activeHost: HOST_A,
        localHostId: LOCAL_EXECUTION_HOST_ID,
        clientHosts,
        outboundServers,
        mention: { server: DESKTOP_ENV_C }
      })
    ).toBeNull()

    // Reachable bots include outbound Server B, so duplicate names trigger chip host labels.
    const collisions = collidingBotMentionNames(
      [botA, ...remote].map((bot) => ({ name: bot.name, hostKey: bot.hostId }))
    )
    expect(shouldShowBotMentionChipHost(botB.name, true, collisions)).toBe(true)
  })

  it('deduplicates bidirectional Server A <-> Server B and preserves approval-bearing @client token while resolving both token forms', () => {
    const clientHosts = new Map<ExecutionHostId, string>([
      [LOCAL_EXECUTION_HOST_ID, INSTALL_DESKTOP],
      [HOST_B, INSTALL_B]
    ])
    const outboundServers = new Map<ExecutionHostId, string>([[HOST_B, SERVER_A_ENV_FOR_B]])

    const remote = selectRemoteMentionBots({
      bots: catalog,
      activeHost: HOST_A,
      localHostId: LOCAL_EXECUTION_HOST_ID,
      clientHosts,
      outboundServers
    })
    expect(remote.map((bot) => bot.id)).toEqual(['bot-local', 'bot-b'])

    // Bidirectional pairing must keep inbound @client so per-message approval holds are never bypassed.
    const targetB = resolveCrossHostBotMentionTarget({
      activeHost: HOST_A,
      localHostId: LOCAL_EXECUTION_HOST_ID,
      targetHostId: HOST_B,
      clientHosts,
      outboundServers
    })
    expect(targetB).toEqual({ client: INSTALL_B })
    expect(crossHostBotMentionToken(botB, targetB ?? undefined)).toBe(
      `[Bot: Eng Bot](bot:bot-b@client:${INSTALL_B})`
    )

    // Pill resolution still resolves both @client:<inst> and existing @<serverAEnvId> tokens.
    expect(
      resolvePairedServerMentionHost({
        activeHost: HOST_A,
        localHostId: LOCAL_EXECUTION_HOST_ID,
        clientHosts,
        outboundServers,
        mention: { client: INSTALL_B }
      })
    ).toBe(HOST_B)
    expect(
      resolvePairedServerMentionHost({
        activeHost: HOST_A,
        localHostId: LOCAL_EXECUTION_HOST_ID,
        clientHosts,
        outboundServers,
        mention: { server: SERVER_A_ENV_FOR_B }
      })
    ).toBe(HOST_B)
  })

  it('preserves local Desktop chat routing with Desktop environmentId and botMentionServerHost', () => {
    const empty = new Map<ExecutionHostId, string>()
    const remote = selectRemoteMentionBots({
      bots: catalog,
      activeHost: LOCAL_EXECUTION_HOST_ID,
      localHostId: LOCAL_EXECUTION_HOST_ID,
      clientHosts: empty,
      outboundServers: empty
    })
    expect(remote.map((bot) => bot.id)).toEqual(['bot-a', 'bot-b', 'bot-c'])

    const targetB = resolveCrossHostBotMentionTarget({
      activeHost: LOCAL_EXECUTION_HOST_ID,
      localHostId: LOCAL_EXECUTION_HOST_ID,
      targetHostId: HOST_B,
      clientHosts: empty,
      outboundServers: empty
    })
    expect(targetB).toEqual({ server: DESKTOP_ENV_B })
    expect(crossHostBotMentionToken(botB, targetB ?? undefined)).toBe(
      `[Bot: Eng Bot](bot:bot-b@${DESKTOP_ENV_B})`
    )
    expect(
      resolvePairedServerMentionHost({
        activeHost: LOCAL_EXECUTION_HOST_ID,
        localHostId: LOCAL_EXECUTION_HOST_ID,
        clientHosts: empty,
        outboundServers: empty,
        mention: { server: DESKTOP_ENV_B }
      })
    ).toBe(HOST_B)
  })

  it('selects Server B bots under the connected Desktop alias when a disconnected alias precedes it for the same serverKey', () => {
    const local: PairedServerHostRead = {
      installationId: INSTALL_DESKTOP,
      servers: [
        {
          environmentId: DESKTOP_ENV_A,
          serverName: 'A',
          serverKey: 'key-a',
          access: null,
          supported: true
        },
        {
          environmentId: 'desktop-env-b-stale',
          serverName: 'B stale',
          serverKey: 'key-b',
          access: null,
          supported: null
        },
        {
          environmentId: DESKTOP_ENV_B,
          serverName: 'B live',
          serverKey: 'key-b',
          access: null,
          supported: true
        }
      ]
    }
    const serverA: PairedServerHostRead = {
      installationId: 'inst-a',
      servers: [
        {
          environmentId: SERVER_A_ENV_FOR_B,
          serverName: 'B',
          serverKey: 'key-b',
          access: null,
          supported: null
        }
      ]
    }
    const outbound = outboundServersOfHost(
      local,
      serverA,
      HOST_A,
      new Set<ExecutionHostId>([HOST_A, HOST_B])
    )
    const remote = selectRemoteMentionBots({
      bots: catalog,
      activeHost: HOST_A,
      localHostId: LOCAL_EXECUTION_HOST_ID,
      clientHosts: new Map(),
      outboundServers: outbound
    })
    expect(remote.map((bot) => bot.id)).toEqual(['bot-b'])
  })

  it('blocks server-form token emission while peer inbound read is pending, transitions cleanly on settle, and keeps existing chips resolved', () => {
    const local: PairedServerHostRead = {
      installationId: INSTALL_DESKTOP,
      servers: [
        {
          environmentId: DESKTOP_ENV_A,
          serverName: 'A',
          serverKey: 'key-a',
          access: null,
          supported: true
        },
        {
          environmentId: DESKTOP_ENV_B,
          serverName: 'B',
          serverKey: 'key-b',
          access: null,
          supported: true
        }
      ]
    }
    const serverA: PairedServerHostRead = {
      installationId: 'inst-a',
      servers: [
        {
          environmentId: SERVER_A_ENV_FOR_B,
          serverName: 'B',
          serverKey: 'key-b',
          access: null,
          supported: true
        }
      ]
    }
    const fullOutbound = outboundServersOfHost(
      local,
      serverA,
      HOST_A,
      new Set<ExecutionHostId>([HOST_A, HOST_B])
    )

    // Phase 1: HOST_B inbound read still in flight -> picker withholds outbound target, existing chip still resolves.
    const pendingReads = new Map<ExecutionHostId, PairedServerHostRead>([
      [LOCAL_EXECUTION_HOST_ID, local],
      [HOST_A, serverA]
    ])
    const pendingClients = resolvePairedServerClients({
      reads: pendingReads,
      serverHostId: HOST_A,
      localHostId: LOCAL_EXECUTION_HOST_ID,
      environmentId: DESKTOP_ENV_A
    })
    const pendingOutbound = verifiedOneWayOutboundServers({
      outboundServers: fullOutbound,
      reads: pendingReads,
      localHostId: LOCAL_EXECUTION_HOST_ID,
      serverHostId: HOST_A
    })
    expect(
      selectRemoteMentionBots({
        bots: catalog,
        activeHost: HOST_A,
        localHostId: LOCAL_EXECUTION_HOST_ID,
        clientHosts: pendingClients,
        outboundServers: pendingOutbound
      }).map((bot) => bot.id)
    ).toEqual(['bot-local'])
    expect(
      resolveCrossHostBotMentionTarget({
        activeHost: HOST_A,
        localHostId: LOCAL_EXECUTION_HOST_ID,
        targetHostId: HOST_B,
        clientHosts: pendingClients,
        outboundServers: pendingOutbound
      })
    ).toBeNull()
    expect(
      resolvePairedServerMentionHost({
        activeHost: HOST_A,
        localHostId: LOCAL_EXECUTION_HOST_ID,
        clientHosts: pendingClients,
        outboundServers: fullOutbound,
        mention: { server: SERVER_A_ENV_FOR_B }
      })
    ).toBe(HOST_B)

    // Phase 2a: HOST_B settles as bidirectional (paired back to key-a) -> emits approval-bearing @client token.
    const bidirReads = new Map<ExecutionHostId, PairedServerHostRead>([
      ...pendingReads,
      [
        HOST_B,
        {
          installationId: INSTALL_B,
          servers: [
            {
              environmentId: 'b-to-a',
              serverName: 'A',
              serverKey: 'key-a',
              access: null,
              supported: true
            }
          ]
        }
      ]
    ])
    const bidirClients = resolvePairedServerClients({
      reads: bidirReads,
      serverHostId: HOST_A,
      localHostId: LOCAL_EXECUTION_HOST_ID,
      environmentId: DESKTOP_ENV_A
    })
    const bidirOutbound = verifiedOneWayOutboundServers({
      outboundServers: fullOutbound,
      reads: bidirReads,
      localHostId: LOCAL_EXECUTION_HOST_ID,
      serverHostId: HOST_A
    })
    expect(
      resolveCrossHostBotMentionTarget({
        activeHost: HOST_A,
        localHostId: LOCAL_EXECUTION_HOST_ID,
        targetHostId: HOST_B,
        clientHosts: bidirClients,
        outboundServers: bidirOutbound
      })
    ).toEqual({ client: INSTALL_B })

    // Phase 2b: HOST_B settles as one-way (not paired to key-a) -> included and emits Server A's env id.
    const oneWayReads = new Map<ExecutionHostId, PairedServerHostRead>([
      ...pendingReads,
      [HOST_B, { installationId: INSTALL_B, servers: [] }]
    ])
    const oneWayOutbound = verifiedOneWayOutboundServers({
      outboundServers: fullOutbound,
      reads: oneWayReads,
      localHostId: LOCAL_EXECUTION_HOST_ID,
      serverHostId: HOST_A
    })
    expect(
      resolveCrossHostBotMentionTarget({
        activeHost: HOST_A,
        localHostId: LOCAL_EXECUTION_HOST_ID,
        targetHostId: HOST_B,
        clientHosts: pendingClients,
        outboundServers: oneWayOutbound
      })
    ).toEqual({ server: SERVER_A_ENV_FOR_B })
  })
})
