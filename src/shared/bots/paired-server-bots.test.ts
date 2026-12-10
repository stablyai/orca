import { describe, expect, it } from 'vitest'
import type { BotRosterEntry } from '../bot-roster'
import { toRuntimeExecutionHostId } from '../execution-host/execution-host'
import { pairedServerBotsToShow, type PairedServerBotsAnswer } from './paired-server-bots'

const bot = (id: string): BotRosterEntry => ({
  id,
  name: id,
  agent: 'claude',
  paused: false,
  specialty: null,
  linked: []
})
const A = toRuntimeExecutionHostId('env-a')
const C = toRuntimeExecutionHostId('env-c')

describe('pairedServerBotsToShow', () => {
  it('lists a peer once and never a listed server, however the pairings loop', () => {
    const fromA: PairedServerBotsAnswer = {
      runtimeId: 'rt-a',
      servers: [
        { environmentId: 'b', name: 'mac-studio', runtimeId: 'rt-b', bots: [bot('x'), bot('x')] },
        // A paired to itself, and to C, which this window lists directly.
        { environmentId: 'self', name: 'orca-ha', runtimeId: 'rt-a', bots: [bot('own')] },
        { environmentId: 'c', name: 'c', runtimeId: 'rt-c', bots: [bot('c1')] },
        { environmentId: 'down', name: 'down', runtimeId: null, bots: null }
      ]
    }
    const fromC: PairedServerBotsAnswer = {
      runtimeId: 'rt-c',
      servers: [
        // C paired back to A, and to B under another pairing id.
        { environmentId: 'a', name: 'orca-ha', runtimeId: 'rt-a', bots: [bot('own')] },
        { environmentId: 'b2', name: 'studio', runtimeId: 'rt-b', bots: [bot('x')] }
      ]
    }
    const shown = pairedServerBotsToShow([
      { hostId: A, answer: fromA },
      { hostId: C, answer: fromC }
    ])
    expect(
      shown.map((server) => [server.name, server.viaHostId, server.bots?.map((b) => b.id)])
    ).toEqual([
      ['mac-studio', A, ['x']],
      ['down', A, undefined]
    ])
  })
})
