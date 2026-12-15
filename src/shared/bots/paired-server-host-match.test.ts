import { describe, expect, it } from 'vitest'
import type { PairedServerListItem } from '../rpc-contract/paired-server-asks-params'
import {
  hostsPairedToServer,
  hostWithInstallation,
  pairedServerKeyOf,
  type PairedServerHostRead
} from './paired-server-host-match'

const server = (
  environmentId: string,
  serverKey: string | null,
  supported: boolean | null = true
): PairedServerListItem => ({
  environmentId,
  serverName: environmentId,
  serverKey,
  access: null,
  supported
})

describe('shared paired-server host match', () => {
  it('matches across hosts by supported serverKey even when environmentId is reused', () => {
    const reads = new Map<string, PairedServerHostRead>([
      ['paired-mac\nlocal', { installationId: 'inst-mac', servers: [server('env-1', 'key-a')] }],
      [
        'paired-mac\nruntime:env-other',
        { installationId: 'inst-other', servers: [server('env-1', 'key-b')] }
      ],
      [
        'paired-linux\nlocal',
        { installationId: 'inst-linux', servers: [server('env-9', 'key-a')] }
      ],
      [
        'paired-mac\nruntime:env-1',
        { installationId: 'inst-server-a', servers: [server('env-self', 'key-a')] }
      ]
    ])

    expect(pairedServerKeyOf(reads.get('paired-mac\nlocal'), 'env-1')).toBe('key-a')
    expect([...hostsPairedToServer(reads, 'key-a', 'paired-mac\nruntime:env-1')]).toEqual([
      ['paired-mac\nlocal', 'inst-mac'],
      ['paired-linux\nlocal', 'inst-linux']
    ])
    expect(hostWithInstallation(reads, 'inst-linux')).toBe('paired-linux\nlocal')
    expect(hostWithInstallation(reads, 'inst-missing')).toBeNull()
  })

  it('excludes hosts with missing installationId or unprobed/unsupported servers', () => {
    const reads = new Map<string, PairedServerHostRead>([
      ['h1', { installationId: null, servers: [server('env-1', 'key-a', true)] }],
      ['h2', { installationId: 'inst-2', servers: [server('env-1', 'key-a', null)] }],
      ['h3', { installationId: 'inst-3', servers: [server('env-1', 'key-a', false)] }],
      ['h4', { installationId: 'inst-4', servers: [server('env-1', null, true)] }]
    ])

    expect(pairedServerKeyOf(reads.get('h2'), 'env-1')).toBeNull()
    expect(pairedServerKeyOf(reads.get('h3'), 'env-1')).toBeNull()
    expect(pairedServerKeyOf(reads.get('h4'), 'env-1')).toBeNull()
    expect([...hostsPairedToServer(reads, 'key-a', 'self')]).toEqual([])
  })
})
