import { afterEach, describe, expect, it } from 'vitest'
import type { PairedRuntimeConnection } from '../pairing/paired-runtime-connection'
import {
  clearRemoteRuntimeOneLink,
  remoteRuntimeOneLinkFor,
  setRemoteRuntimeOneLink,
  type RemoteRuntimeOneLink
} from './remote-runtime-one-link'

const hostA: PairedRuntimeConnection = {
  endpoint: 'relay://host-a',
  hostPublicKeyB64: 'pk-a',
  credential: { kind: 'token', deviceToken: 'tok-a' }
}

const hostB: PairedRuntimeConnection = {
  endpoint: 'relay://host-b',
  hostPublicKeyB64: 'pk-b',
  credential: { kind: 'token', deviceToken: 'tok-b' }
}

function stubLink(generation: number): RemoteRuntimeOneLink {
  return {
    socketGeneration: { peek: () => generation },
    request: async () => {
      throw new Error('unused')
    },
    subscribe: async () => {
      throw new Error('unused')
    }
  }
}

describe('remoteRuntimeOneLink registry ownership', () => {
  afterEach(() => {
    clearRemoteRuntimeOneLink('env-1')
    clearRemoteRuntimeOneLink('env-2')
  })

  it('does not evict a newer owner when a superseded owner clears its link', () => {
    const first = stubLink(1)
    const second = stubLink(2)

    setRemoteRuntimeOneLink('env-1', hostA, () => first)
    setRemoteRuntimeOneLink('env-2', hostA, () => second)

    clearRemoteRuntimeOneLink('env-1')

    expect(remoteRuntimeOneLinkFor(hostA)).toBe(second)
  })

  it('preserves the newer owner when a superseded owner clears via null or moves hosts', () => {
    const first = stubLink(1)
    const second = stubLink(2)
    const moved = stubLink(3)

    setRemoteRuntimeOneLink('env-1', hostA, () => first)
    setRemoteRuntimeOneLink('env-2', hostA, () => second)
    setRemoteRuntimeOneLink('env-1', hostA, null)

    expect(remoteRuntimeOneLinkFor(hostA)).toBe(second)

    setRemoteRuntimeOneLink('env-1', hostA, () => first)
    setRemoteRuntimeOneLink('env-2', hostA, () => second)
    setRemoteRuntimeOneLink('env-1', hostB, () => moved)

    expect(remoteRuntimeOneLinkFor(hostA)).toBe(second)
    expect(remoteRuntimeOneLinkFor(hostB)).toBe(moved)
  })

  it('removes the link when its current owner clears it or switches hosts', () => {
    const first = stubLink(1)
    const moved = stubLink(2)

    setRemoteRuntimeOneLink('env-1', hostA, () => first)
    expect(remoteRuntimeOneLinkFor(hostA)).toBe(first)

    setRemoteRuntimeOneLink('env-1', hostB, () => moved)
    expect(remoteRuntimeOneLinkFor(hostA)).toBeNull()
    expect(remoteRuntimeOneLinkFor(hostB)).toBe(moved)

    clearRemoteRuntimeOneLink('env-1')
    expect(remoteRuntimeOneLinkFor(hostB)).toBeNull()
  })
})
