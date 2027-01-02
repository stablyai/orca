import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { PairedServerListItem } from '../../rpc-contract/paired-server-asks-params'
import {
  hostsPairedToServer,
  hostWithInstallation,
  outboundServersOfHost,
  pairedServerKeyOf,
  unresolvedOutboundProbeHosts,
  verifiedOneWayOutboundServers,
  type PairedServerHostRead
} from './paired-server-host-match'

const server = (
  environmentId: string,
  serverKey: string | null,
  supported: boolean | null = true,
  extra: Partial<PairedServerListItem> = {}
): PairedServerListItem => ({
  environmentId,
  serverName: environmentId,
  serverKey,
  access: null,
  supported,
  ...extra
})

describe('paired server host match', () => {
  const reads = new Map<ExecutionHostId, PairedServerHostRead>([
    ['local', { installationId: 'inst-mac', servers: [server('env-mac-s', 'key-s')] }],
    ['runtime:env-wsl', { installationId: 'inst-wsl', servers: [server('env-wsl-s', 'key-s')] }],
    ['runtime:env-box', { installationId: 'inst-box', servers: [server('env-box-t', 'key-t')] }],
    [
      'runtime:env-old',
      { installationId: 'inst-old', servers: [server('env-old-s', 'key-s', false)] }
    ],
    ['runtime:env-s', { installationId: 'inst-s', servers: [server('env-s-mac', 'key-mac')] }]
  ])

  it('finds every host paired to the chat server by its host key, never the server itself', () => {
    expect(pairedServerKeyOf(reads.get('local'), 'env-mac-s')).toBe('key-s')
    expect([...hostsPairedToServer(reads, 'key-s', 'runtime:env-s')]).toEqual([
      ['local', 'inst-mac'],
      ['runtime:env-wsl', 'inst-wsl']
    ])
    expect(hostWithInstallation(reads, 'inst-wsl')).toBe('runtime:env-wsl')
  })

  it('knows no key for a server not yet probed or unable to send asks', () => {
    const host: PairedServerHostRead = {
      installationId: 'inst',
      servers: [
        server('env-new', null, null),
        server('env-unprobed', 'key-unprobed', null),
        server('env-old', 'key-old', false)
      ]
    }
    expect(pairedServerKeyOf(host, 'env-new')).toBeNull()
    expect(pairedServerKeyOf(host, 'env-unprobed')).toBeNull()
    expect(pairedServerKeyOf(host, 'env-old')).toBeNull()
    expect(
      hostsPairedToServer(new Map([['runtime:env-wsl', host]]), 'key-unprobed', 'local')
    ).toEqual(new Map())
  })
})

describe('outboundServersOfHost', () => {
  const HOST_A: ExecutionHostId = 'runtime:mac-a'

  it('matches one-way Server A -> Server B by serverKey and maps Desktop host id to Server A environmentId', () => {
    const local: PairedServerHostRead = {
      installationId: 'inst-mac',
      servers: [server('mac-a', 'key-a', true), server('mac-b', 'key-b', true)]
    }
    const serverA: PairedServerHostRead = {
      installationId: 'inst-a',
      servers: [server('a-to-b', 'key-b', true)]
    }
    expect([...outboundServersOfHost(local, serverA, HOST_A)]).toEqual([
      ['runtime:mac-b', 'a-to-b']
    ])
  })

  it('matches when supported is false or null as long as serverKey is non-null, keeping first entry per serverKey', () => {
    const local: PairedServerHostRead = {
      installationId: 'inst-mac',
      servers: [
        server('mac-a', 'key-a', true),
        server('mac-unprobed', 'key-unprobed', null),
        server('mac-old', 'key-old', false)
      ]
    }
    const serverA: PairedServerHostRead = {
      installationId: 'inst-a',
      servers: [
        server('a-unprobed-first', 'key-unprobed', null),
        server('a-unprobed-second', 'key-unprobed', true),
        server('a-old', 'key-old', false)
      ]
    }
    expect([...outboundServersOfHost(local, serverA, HOST_A)]).toEqual([
      ['runtime:mac-unprobed', 'a-unprobed-first'],
      ['runtime:mac-old', 'a-old']
    ])
  })

  it('ignores entries with null/blank serverKey, empty environmentId, or sharedAgentName on either side', () => {
    const local: PairedServerHostRead = {
      installationId: 'inst-mac',
      servers: [
        server('mac-a', 'key-a'),
        server('mac-null-key', null),
        server('mac-blank-key', '   '),
        server('', 'key-empty-local'),
        server('mac-shared-local', 'key-shared-local', true, { sharedAgentName: 'Ranger' }),
        server('mac-shared-remote', 'key-shared-remote', true),
        server('mac-good', 'key-good', true)
      ]
    }
    const serverA: PairedServerHostRead = {
      installationId: 'inst-a',
      servers: [
        server('a-null-key', null),
        server('a-blank-key', '   '),
        server('', 'key-empty-remote'),
        server('a-empty-local', 'key-empty-local'),
        server('a-shared-local', 'key-shared-local', true),
        server('a-shared-remote', 'key-shared-remote', true, { sharedAgentName: 'Scout' }),
        server('a-good', 'key-good', true)
      ]
    }
    expect([...outboundServersOfHost(local, serverA, HOST_A)]).toEqual([
      ['runtime:mac-good', 'a-good']
    ])
  })

  it('deduplicates multiple Desktop environments sharing the same serverKey so no duplicate remote target is emitted', () => {
    const local: PairedServerHostRead = {
      installationId: 'inst-mac',
      servers: [
        server('mac-a', 'key-a'),
        server('mac-b-primary', 'key-b'),
        server('mac-b-alias', ' key-b '),
        server('mac-c', 'key-c')
      ]
    }
    const serverA: PairedServerHostRead = {
      installationId: 'inst-a',
      servers: [server('a-to-b', 'key-b'), server('a-to-c', 'key-c')]
    }
    expect([...outboundServersOfHost(local, serverA, HOST_A)]).toEqual([
      ['runtime:mac-b-primary', 'a-to-b'],
      ['runtime:mac-c', 'a-to-c']
    ])
  })

  it('excludes relayed WSL hosts on either side and paired server local WSL hosts', () => {
    const local: PairedServerHostRead = {
      installationId: 'inst-mac',
      servers: [
        server('mac-a', 'key-a'),
        server('relayed-wsl:mac-a:wsl%3AUbuntu', 'key-wsl-a'),
        server('mac-direct-wsl-a', 'key-wsl-a-direct'),
        server('mac-b', 'key-b')
      ]
    }
    const serverA: PairedServerHostRead = {
      installationId: 'inst-a',
      servers: [
        server('a-relayed-match', 'key-wsl-a'),
        server('wsl:Ubuntu', 'key-wsl-a-direct'),
        server('relayed-wsl:win:wsl%3ADebian', 'key-b-relayed'),
        server('a-to-b', 'key-b')
      ]
    }
    expect([...outboundServersOfHost(local, serverA, HOST_A)]).toEqual([
      ['runtime:mac-b', 'a-to-b']
    ])
  })

  it('excludes serverHostId itself and any duplicate Desktop pairing sharing its serverKey', () => {
    const local: PairedServerHostRead = {
      installationId: 'inst-mac',
      servers: [server('mac-a', 'key-a'), server('mac-a-dup', 'key-a'), server('mac-b', 'key-b')]
    }
    const serverA: PairedServerHostRead = {
      installationId: 'inst-a',
      servers: [server('a-self', 'key-a'), server('a-b', 'key-b')]
    }
    expect([...outboundServersOfHost(local, serverA, HOST_A)]).toEqual([['runtime:mac-b', 'a-b']])
  })

  it('excludes servers Desktop is not paired to and returns empty map when local or serverHost is undefined', () => {
    const local: PairedServerHostRead = {
      installationId: 'inst-mac',
      servers: [server('mac-a', 'key-a')]
    }
    const serverA: PairedServerHostRead = {
      installationId: 'inst-a',
      servers: [server('a-only', 'key-only-on-a')]
    }
    expect(outboundServersOfHost(local, serverA, HOST_A)).toEqual(new Map())
    expect(outboundServersOfHost(undefined, serverA, HOST_A)).toEqual(new Map())
    expect(outboundServersOfHost(local, undefined, HOST_A)).toEqual(new Map())
  })

  it('prefers a connected Desktop alias over an earlier disconnected alias sharing the same serverKey', () => {
    const local: PairedServerHostRead = {
      installationId: 'inst-mac',
      servers: [
        server('mac-a', 'key-a'),
        server('mac-b-disconnected', 'key-b'),
        server('mac-b-connected', 'key-b')
      ]
    }
    const serverA: PairedServerHostRead = {
      installationId: 'inst-a',
      servers: [server('a-to-b', 'key-b')]
    }
    const preferred = new Set<ExecutionHostId>(['runtime:mac-a', 'runtime:mac-b-connected'])
    expect([...outboundServersOfHost(local, serverA, HOST_A, preferred)]).toEqual([
      ['runtime:mac-b-connected', 'a-to-b']
    ])
    // Both aliases preferred or neither preferred: deterministically picks first matching alias once.
    const both = new Set<ExecutionHostId>(['runtime:mac-b-disconnected', 'runtime:mac-b-connected'])
    expect([...outboundServersOfHost(local, serverA, HOST_A, both)]).toEqual([
      ['runtime:mac-b-disconnected', 'a-to-b']
    ])
    expect([...outboundServersOfHost(local, serverA, HOST_A, new Set())]).toEqual([
      ['runtime:mac-b-disconnected', 'a-to-b']
    ])
  })
})

describe('verifiedOneWayOutboundServers', () => {
  const HOST_A: ExecutionHostId = 'runtime:mac-a'
  const HOST_B: ExecutionHostId = 'runtime:mac-b'
  const outbound = new Map<ExecutionHostId, string>([[HOST_B, 'a-to-b']])
  const localRead: PairedServerHostRead = {
    installationId: 'inst-mac',
    servers: [server('mac-a', 'key-a', true), server('mac-b', 'key-b', true)]
  }
  const serverARead: PairedServerHostRead = {
    installationId: 'inst-a',
    servers: [server('a-to-b', 'key-b', true)]
  }

  it('withholds outbound server-form targets while peer inbound read is pending, incomplete, or paired back to Server A', () => {
    const pendingReads = new Map<ExecutionHostId, PairedServerHostRead>([
      ['local', localRead],
      [HOST_A, serverARead]
    ])
    expect(
      verifiedOneWayOutboundServers({
        outboundServers: outbound,
        reads: pendingReads,
        localHostId: 'local',
        serverHostId: HOST_A
      })
    ).toEqual(new Map())

    // Settled bidirectional read (supported: true or null) stays withheld from outbound-only map.
    const bidirReads = new Map<ExecutionHostId, PairedServerHostRead>([
      ['local', localRead],
      [HOST_A, serverARead],
      [HOST_B, { installationId: 'inst-b', servers: [server('b-to-a', 'key-a', null)] }]
    ])
    expect(
      verifiedOneWayOutboundServers({
        outboundServers: outbound,
        reads: bidirReads,
        localHostId: 'local',
        serverHostId: HOST_A
      })
    ).toEqual(new Map())

    // Incomplete peer read (servers RPC rejected) stays withheld.
    const oneWayReads = new Map<ExecutionHostId, PairedServerHostRead>([
      ['local', localRead],
      [HOST_A, serverARead],
      [HOST_B, { installationId: 'inst-b', servers: [] }]
    ])
    expect(
      verifiedOneWayOutboundServers({
        outboundServers: outbound,
        reads: oneWayReads,
        localHostId: 'local',
        serverHostId: HOST_A,
        incompleteHosts: new Set<ExecutionHostId>([HOST_B])
      })
    ).toEqual(new Map())

    // Settled complete one-way read exposes HOST_B -> a-to-b.
    expect([
      ...verifiedOneWayOutboundServers({
        outboundServers: outbound,
        reads: oneWayReads,
        localHostId: 'local',
        serverHostId: HOST_A
      })
    ]).toEqual([[HOST_B, 'a-to-b']])
  })

  it('allows outbound targets when Server A itself cannot send inbound asks and withholds while Server A probe is null', () => {
    const oldLocal: PairedServerHostRead = {
      installationId: 'inst-mac',
      servers: [server('mac-a', 'key-a', false), server('mac-b', 'key-b', null)]
    }
    expect([
      ...verifiedOneWayOutboundServers({
        outboundServers: outbound,
        reads: new Map<ExecutionHostId, PairedServerHostRead>([
          ['local', oldLocal],
          [HOST_A, serverARead]
        ]),
        localHostId: 'local',
        serverHostId: HOST_A
      })
    ]).toEqual([[HOST_B, 'a-to-b']])

    const unprobedLocal: PairedServerHostRead = {
      installationId: 'inst-mac',
      servers: [server('mac-a', 'key-a', null), server('mac-b', 'key-b', null)]
    }
    expect(
      verifiedOneWayOutboundServers({
        outboundServers: outbound,
        reads: new Map<ExecutionHostId, PairedServerHostRead>([
          ['local', unprobedLocal],
          [HOST_A, serverARead],
          [HOST_B, { installationId: 'inst-b', servers: [] }]
        ]),
        localHostId: 'local',
        serverHostId: HOST_A
      })
    ).toEqual(new Map())
  })

  it('withholds outbound target and schedules probe refresh when a peer has an unreadable null serverKey', () => {
    const unreadableReads = new Map<ExecutionHostId, PairedServerHostRead>([
      ['local', localRead],
      [HOST_A, serverARead],
      [HOST_B, { installationId: 'inst-b', servers: [server('b-unreadable', null, null)] }]
    ])

    // Existing mention-pill mapping stays intact while peer B has an unreadable key.
    expect([
      ...outboundServersOfHost(unreadableReads.get('local'), unreadableReads.get(HOST_A), HOST_A)
    ]).toEqual([[HOST_B, 'a-to-b']])

    // Picker verification withholds HOST_B and marks HOST_B as needing refresh.
    expect(
      verifiedOneWayOutboundServers({
        outboundServers: outbound,
        reads: unreadableReads,
        localHostId: 'local',
        serverHostId: HOST_A
      })
    ).toEqual(new Map())
    expect(
      unresolvedOutboundProbeHosts({
        outboundServers: outbound,
        reads: unreadableReads,
        localHostId: 'local',
        serverHostId: HOST_A
      })
    ).toEqual([HOST_B])

    // Once B's pairing keys resolve to a readable key other than key-a, B is admitted with no refresh left.
    const resolvedReads = new Map<ExecutionHostId, PairedServerHostRead>([
      ['local', localRead],
      [HOST_A, serverARead],
      [HOST_B, { installationId: 'inst-b', servers: [server('b-to-c', 'key-c', true)] }]
    ])
    expect([
      ...verifiedOneWayOutboundServers({
        outboundServers: outbound,
        reads: resolvedReads,
        localHostId: 'local',
        serverHostId: HOST_A
      })
    ]).toEqual([[HOST_B, 'a-to-b']])
    expect(
      unresolvedOutboundProbeHosts({
        outboundServers: outbound,
        reads: resolvedReads,
        localHostId: 'local',
        serverHostId: HOST_A
      })
    ).toEqual([])
  })

  it('includes live hosts with missing pairing snapshots in unresolvedOutboundProbeHosts while skipping offline missing peers', () => {
    const missingPeerReads = new Map<ExecutionHostId, PairedServerHostRead>([
      ['local', localRead],
      [HOST_A, serverARead]
    ])

    // Live peer HOST_B with no snapshot yet (e.g. both initial RPCs rejected) is scheduled for bounded retry.
    expect(
      unresolvedOutboundProbeHosts({
        outboundServers: outbound,
        reads: missingPeerReads,
        localHostId: 'local',
        serverHostId: HOST_A,
        liveHosts: new Set<ExecutionHostId>(['local', HOST_A, HOST_B])
      })
    ).toEqual([HOST_B])

    // Offline peer HOST_B (absent from liveHosts) is not retried.
    expect(
      unresolvedOutboundProbeHosts({
        outboundServers: outbound,
        reads: missingPeerReads,
        localHostId: 'local',
        serverHostId: HOST_A,
        liveHosts: new Set<ExecutionHostId>(['local', HOST_A])
      })
    ).toEqual([])

    // Missing live Server A snapshot is scheduled even while outboundServers is empty, and clears once settled.
    expect(
      unresolvedOutboundProbeHosts({
        outboundServers: new Map(),
        reads: new Map<ExecutionHostId, PairedServerHostRead>([['local', localRead]]),
        localHostId: 'local',
        serverHostId: HOST_A,
        liveHosts: new Set<ExecutionHostId>(['local', HOST_A])
      })
    ).toEqual([HOST_A])
    expect(
      unresolvedOutboundProbeHosts({
        outboundServers: new Map(),
        reads: new Map<ExecutionHostId, PairedServerHostRead>([
          ['local', localRead],
          [HOST_A, { installationId: 'inst-a', servers: [] }]
        ]),
        localHostId: 'local',
        serverHostId: HOST_A,
        liveHosts: new Set<ExecutionHostId>(['local', HOST_A])
      })
    ).toEqual([])
  })
})
