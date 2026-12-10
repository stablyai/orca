import { expect, it } from 'vitest'
import { createPairedE2EEClientHandshake } from './paired-e2ee-client-handshake'
import { NODE_PAIRED_E2EE_PRIMITIVES as primitives } from './node/paired-e2ee-node-primitives'
import { sealedReadyError } from '../remote-runtime-sealed-frame'
import { RemoteRuntimeRequestResponseRouter } from '../requests/remote-runtime-request-response-router'
import { RemoteRuntimeSubscriptionFrameRouter } from '../requests/remote-runtime-subscription-frame-router'

const newKeyB64 = (): string => primitives.publicKeyToBase64(primitives.generateKeyPair().publicKey)

function v2Handshake(hostPublicKeyB64: string) {
  return createPairedE2EEClientHandshake({
    primitives,
    hostPublicKeyB64,
    framing: 'v2',
    transport: 'direct'
  })
}

it('the request and subscription sockets refuse a re-keyed host’s ready naming its type, version, protocol and key mismatch, never its keys or nonces', () => {
  const pinned = newKeyB64()
  const handshake = v2Handshake(pinned)
  const hello: { clientNonceB64: string; context: unknown } = JSON.parse(handshake.helloText())
  const rekeyed = newKeyB64()
  const desktopNonceB64 = Buffer.alloc(32, 7).toString('base64')
  // A re-keyed host's otherwise valid ready.
  const frame = JSON.stringify({
    type: 'e2ee_ready',
    v: 2,
    desktopPublicKeyB64: rekeyed,
    clientNonceB64: hello.clientNonceB64,
    desktopNonceB64,
    selection: { framing: 2, payloadKinds: ['text', 'binary'] },
    context: hello.context
  })
  const errors: Error[] = []
  const shared = { handshake, sealAuth: async () => '', isSettled: () => false, send: () => {} }
  new RemoteRuntimeRequestResponseRouter({
    ...shared,
    serializedStatusRequest: null,
    requestId: 'request',
    statusRequestId: null,
    sendRequestedRpc: () => {},
    refreshTimeout: () => {},
    finishError: (error) => errors.push(error),
    finishResponse: () => {}
  }).handleFrame(frame)
  new RemoteRuntimeSubscriptionFrameRouter({
    ...shared,
    serializedRequest: '{}',
    requestId: 'subscription',
    fail: (error) => errors.push(error),
    onAuthenticated: () => {},
    callbacks: { onResponse: () => {} }
  }).handleFrame(Buffer.from(frame), false)

  const peerHandshake = {
    framing: 'v2',
    frameKind: 'text',
    frameLength: frame.length,
    shape: 'object',
    type: 'e2ee_ready',
    version: 2,
    protocol: 'orca-mobile-e2ee',
    transport: 'direct',
    selectedFraming: 2,
    hostKeyMatches: false,
    fieldNames: [
      'clientNonceB64',
      'context',
      'desktopNonceB64',
      'desktopPublicKeyB64',
      'selection',
      'type',
      'v'
    ]
  }
  expect(errors).toMatchObject([
    {
      code: 'invalid_runtime_response',
      message: 'Remote Orca runtime returned an unexpected E2EE handshake frame.',
      pairingStage: 'host-identity'
    },
    {
      code: 'invalid_runtime_response',
      message: 'Remote Orca runtime returned an unexpected E2EE handshake frame.'
    }
  ])
  expect(errors.map((error) => ('data' in error ? error.data : null))).toEqual([
    { peerHandshake },
    { peerHandshake }
  ])
  const evidence = JSON.stringify(errors.map((error) => ('data' in error ? error.data : null)))
  for (const secret of [rekeyed, pinned, desktopNonceB64, hello.clientNonceB64]) {
    expect(evidence).not.toContain(secret)
  }
})

it('keeps nothing of an unparseable or hostile frame but its shape and allowlisted names', () => {
  const handshake = v2Handshake(newKeyB64())
  const body = 'deviceToken=s3cr3t payload'
  const relayHostId = 'AbCdEf0123_-xyZ9'
  const unparseable = `<html>${body}</html>`
  const hostile = JSON.stringify({
    type: relayHostId,
    v: 1e12,
    error: body,
    context: { relayHostId, transport: body },
    [body]: 1
  })

  const invalid = sealedReadyError(handshake, unparseable)
  expect(invalid?.message).toBe('Remote Orca runtime returned an invalid E2EE handshake frame.')
  expect(invalid?.data).toEqual({
    peerHandshake: {
      framing: 'v2',
      frameKind: 'text',
      frameLength: unparseable.length,
      shape: 'unparseable'
    }
  })
  expect(sealedReadyError(handshake, hostile)?.data).toEqual({
    peerHandshake: {
      framing: 'v2',
      frameKind: 'text',
      frameLength: hostile.length,
      shape: 'object',
      type: 'other',
      version: 'other',
      transport: 'other',
      fieldNames: ['context', 'error', 'type', 'v'],
      otherFieldCount: 1
    }
  })
  expect(sealedReadyError(handshake, new Uint8Array(9))?.data).toEqual({
    peerHandshake: { framing: 'v2', frameKind: 'binary', frameLength: 9, shape: 'binary' }
  })
  for (const frame of [unparseable, hostile]) {
    const evidence = JSON.stringify(sealedReadyError(handshake, frame)?.data)
    expect(evidence).not.toContain('s3cr3t')
    expect(evidence).not.toContain(relayHostId)
  }
})
