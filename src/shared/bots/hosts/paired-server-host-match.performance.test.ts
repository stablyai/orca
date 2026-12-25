// Guards early-exit lookup (hostWithInstallation, resolveBotMentionTargetHost) and single-pass
// hostsPairedToServer without materializing Map copies across K paired hosts.
import { describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId, type ExecutionHostId } from '../../execution-host/execution-host'
import type { PairedServerListItem } from '../../rpc-contract/paired-server-asks-params'
import { botMentionServerHost, resolveBotMentionTargetHost } from '../chats/bot-mention-targets'
import {
  hostsPairedToServer,
  hostWithInstallation,
  type PairedServerHostRead
} from './paired-server-host-match'

function countedMap<K, V>(
  entries: readonly (readonly [K, V])[]
): {
  map: ReadonlyMap<K, V>
  visits: () => number
} {
  const inner = new Map<K, V>(entries)
  let count = 0
  Object.defineProperty(inner, Symbol.iterator, {
    value() {
      const iter = Map.prototype[Symbol.iterator].call(inner)
      return {
        next(): IteratorResult<[K, V]> {
          const step = iter.next()
          if (!step.done) {
            count += 1
          }
          return step
        }
      }
    }
  })
  return { map: inner, visits: () => count }
}

const server = (environmentId: string, serverKey: string): PairedServerListItem => ({
  environmentId,
  serverName: environmentId,
  serverKey,
  access: null,
  supported: true
})

describe('paired-server host match perf contracts', () => {
  it.each([5, 50])('early-exits on first installation match at K=%i hosts', (count) => {
    const entries: [ExecutionHostId, PairedServerHostRead][] = Array.from(
      { length: count },
      (_, i) => [
        i === 0 ? 'local' : toRuntimeExecutionHostId(`env-${i}`),
        { installationId: `inst-${i}`, servers: [server(`s-${i}`, 'key-s')] }
      ]
    )
    const { map: reads, visits } = countedMap(entries)

    expect(hostWithInstallation(reads, 'inst-0')).toBe('local')
    expect(visits()).toBe(1)

    const clientEntries: [ExecutionHostId, string][] = entries.map(([id, read]) => [
      id,
      read.installationId!
    ])
    const { map: clientHosts, visits: clientVisits } = countedMap(clientEntries)

    expect(
      resolveBotMentionTargetHost(
        'runtime:env-s',
        clientHosts,
        { client: 'inst-0' },
        botMentionServerHost
      )
    ).toBe('local')
    expect(clientVisits()).toBe(1)
  })

  it.each([5, 50])('matches paired hosts in a single pass at K=%i hosts', (count) => {
    const entries: [ExecutionHostId, PairedServerHostRead][] = Array.from(
      { length: count },
      (_, i) => [
        i === 0 ? 'local' : toRuntimeExecutionHostId(`env-${i}`),
        {
          installationId: `inst-${i}`,
          servers: [server(`s-${i}`, i % 2 === 0 ? 'key-s' : 'key-other')]
        }
      ]
    )
    const { map: reads, visits } = countedMap(entries)

    const matched = hostsPairedToServer(reads, 'key-s', 'local')

    expect(visits()).toBe(count)
    expect(matched.size).toBe(Math.ceil(count / 2) - 1)
    expect(matched.has('local')).toBe(false)
    expect(matched.get('runtime:env-2')).toBe('inst-2')
  })
})
