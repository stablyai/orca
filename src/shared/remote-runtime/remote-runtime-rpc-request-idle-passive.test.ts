// A request's envelope can tag it idle-passive (the CLI's relayed status probe): the frame carries
// the top-level tag the paired machine's relay reads, so it never wakes the host it names.
import { describe, expect, it } from 'vitest'
import { serializeRemoteRuntimeRpcRequest } from './remote-runtime-memory-limits'

const frame = (
  envelope?: Parameters<typeof serializeRemoteRuntimeRpcRequest>[0]['envelope']
): unknown =>
  JSON.parse(
    serializeRemoteRuntimeRpcRequest({
      requestId: 'r',
      deviceToken: 't',
      method: 'status.get',
      params: undefined,
      envelope
    })
  )

describe('a serialized runtime request', () => {
  it('carries idlePassive when its envelope tags it, beside the host it is relayed to', () => {
    expect(frame({ executionHost: 'runtime:wsl%3AUbuntu', idlePassive: true })).toMatchObject({
      idlePassive: true,
      executionHost: 'runtime:wsl%3AUbuntu'
    })
  })

  it('stays untagged otherwise', () => {
    expect(frame({ executionHost: 'runtime:wsl%3AUbuntu' })).not.toHaveProperty('idlePassive')
  })
})
