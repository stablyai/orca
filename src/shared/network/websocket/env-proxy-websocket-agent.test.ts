import { generateKeyPairSync, sign } from 'node:crypto'
import { createServer as createHttpServer, type IncomingMessage, type Server } from 'node:http'
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https'
import { createServer as createNetServer, isIP, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { TLSSocket } from 'node:tls'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { setNetworkProxySettingsSource } from '../../../main/browser/network/execution-routes/browser-network-proxy-settings-source'
import { setDefaultProxySessionResolver } from '../../../main/network/electron-default-proxy-session'
import { lookupPairedRuntimeRoute } from '../../../main/network/websocket-proxy-route'
import {
  createPairedRuntimeWebSocket,
  setPairedRuntimeProxyResolver
} from '../../remote-runtime/requests/paired-runtime-websocket'
import { createConnectorWakeSocket } from '../../../main/connector-cloud/connector-wake-socket'
import { createRelayControlSocket } from '../../../main/runtime/mobile-cloud-relay/control-channel/relay-control-socket-factory'
import { CloudRelayTransport } from '../../../main/runtime/rpc/transports/relay-transport'
import type { PairedRuntimeConnection } from '../../remote-runtime/pairing/paired-runtime-connection'
import { sendRemoteRuntimeRequestOnSocket } from '../../remote-runtime/requests/remote-runtime-request-socket'
import { openRemoteRuntimeWebSocket } from '../../remote-runtime/requests/remote-runtime-request-websocket'
import { subscribeRemoteRuntimeTransport } from '../../remote-runtime/requests/remote-runtime-subscription-transport'
import { createRelayNetworkRoutes } from '../../../main/runtime/mobile-cloud-relay/relay-network-routes'
import { listeningPort, startConnectProxy } from './connect-proxy.test-fixture'
import {
  createEnvProxiedWebSocket,
  resolveEnvProxyUrlForWebSocket
} from './env-proxy-websocket-agent'
import {
  FALLBACK_TUNNEL_BUDGET_MS,
  RoutedWebSocketAgent,
  type WebSocketRoute
} from './routed-websocket-agent'

function tlv(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts)
  const len: number[] = []
  if (body.length < 0x80) {
    len.push(body.length)
  } else {
    for (let rem = body.length; rem > 0; rem >>= 8) {
      len.unshift(rem & 0xff)
    }
    len.unshift(0x80 | len.length)
  }
  return Buffer.concat([Buffer.from([tag, ...len]), body])
}

function derOid(oid: string): Buffer {
  const parts = oid.split('.').map(Number)
  const out = [parts[0]! * 40 + parts[1]!]
  for (const value of parts.slice(2)) {
    const enc = [value & 0x7f]
    for (let rem = value >> 7; rem > 0; rem >>= 7) {
      enc.unshift((rem & 0x7f) | 0x80)
    }
    out.push(...enc)
  }
  return tlv(0x06, Buffer.from(out))
}

function createSelfSignedCertForHost(host: string): { key: string; cert: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const ecdsaSha256 = tlv(0x30, derOid('1.2.840.10045.4.3.2'))
  const cn = tlv(0x30, tlv(0x31, tlv(0x30, derOid('2.5.4.3'), tlv(0x0c, Buffer.from(host)))))
  const sanEntry =
    isIP(host) === 4
      ? tlv(0x87, Buffer.from(host.split('.').map(Number)))
      : tlv(0x82, Buffer.from(host, 'ascii'))
  const extensions = tlv(
    0x30,
    tlv(
      0x30,
      derOid('2.5.29.19'),
      Buffer.from([0x01, 0x01, 0xff]),
      tlv(0x04, tlv(0x30, Buffer.from([0x01, 0x01, 0xff])))
    ),
    tlv(0x30, derOid('2.5.29.17'), tlv(0x04, tlv(0x30, sanEntry)))
  )
  const tbs = tlv(
    0x30,
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, Buffer.from([1])),
    ecdsaSha256,
    cn,
    tlv(
      0x30,
      tlv(0x17, Buffer.from('200101000000Z', 'ascii')),
      tlv(0x17, Buffer.from('491231235959Z', 'ascii'))
    ),
    cn,
    publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, extensions)
  )
  const certDer = tlv(
    0x30,
    tbs,
    ecdsaSha256,
    tlv(0x03, Buffer.from([0]), sign('sha256', tbs, privateKey))
  )
  const pemBody = certDer
    .toString('base64')
    .match(/.{1,64}/g)!
    .join('\n')
  return {
    key: String(privateKey.export({ type: 'pkcs8', format: 'pem' })),
    cert: `-----BEGIN CERTIFICATE-----\n${pemBody}\n-----END CERTIFICATE-----\n`
  }
}

async function startWsEchoServer(tlsHost?: string): Promise<{
  port: number
  cert: string | undefined
  seenServerNames: string[]
  requests: IncomingMessage[]
  close: () => Promise<void>
}> {
  const seenServerNames: string[] = []
  const requests: IncomingMessage[] = []
  const tls = tlsHost ? createSelfSignedCertForHost(tlsHost) : null
  const server: Server | HttpsServer = tls ? createHttpsServer(tls) : createHttpServer()
  if (tls) {
    server.on('secureConnection', (tlsSocket: { servername?: string | false }) => {
      if (typeof tlsSocket.servername === 'string') {
        seenServerNames.push(tlsSocket.servername)
      }
    })
  }
  const wss = new WebSocketServer({ server })
  wss.on('connection', (ws, req) => {
    requests.push(req)
    ws.on('message', (data, isBinary) => ws.send(data, { binary: isBinary }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: listeningPort(server),
    cert: tls?.cert,
    seenServerNames,
    requests,
    close: async () => {
      for (const client of wss.clients) {
        client.terminate()
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()))
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

function waitForOpenAndEcho(ws: WebSocket, payload: string): Promise<string> {
  return new Promise((resolve, reject) => {
    ws.once('error', reject)
    ws.once('open', () => ws.send(payload))
    ws.once('message', (raw) => resolve(raw.toString()))
  })
}

function waitForError(ws: WebSocket): Promise<Error> {
  return new Promise((resolve, reject) => {
    ws.once('error', resolve)
    ws.once('open', () => reject(new Error('Expected socket error, but socket opened')))
  })
}

describe('env-proxy-websocket-agent', () => {
  const cleanups: (() => Promise<void>)[] = []
  const savedEnv: Record<string, string | undefined> = {}
  const PROXY_KEYS = [
    'HTTPS_PROXY',
    'https_proxy',
    'HTTP_PROXY',
    'http_proxy',
    'ALL_PROXY',
    'all_proxy',
    'NO_PROXY',
    'no_proxy'
  ] as const

  const withProcessProxyEnv = (overrides: Record<string, string | undefined>): void => {
    for (const key of PROXY_KEYS) {
      if (!(key in savedEnv)) {
        savedEnv[key] = process.env[key]
      }
      delete process.env[key]
    }
    // Set after every delete: Windows env names ignore case, so deleting http_proxy after
    // setting HTTP_PROXY would remove the override.
    for (const key of PROXY_KEYS) {
      const next = overrides[key]
      if (next !== undefined) {
        process.env[key] = next
      }
    }
  }

  afterEach(async () => {
    for (const key of Object.keys(savedEnv)) {
      const prev = savedEnv[key]
      if (prev === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = prev
      }
      delete savedEnv[key]
    }
    while (cleanups.length > 0) {
      await cleanups.pop()!()
    }
  })

  it('resolves env proxy precedence, protocol matching, port validation, and NO_PROXY/loopback bypass', () => {
    const cases: [string, Record<string, string | undefined>, string | null][] = [
      ['wss://relay.orca.dev/v1/host/control', {}, null],
      ['wss://relay.orca.dev/v1/host/control', { HTTP_PROXY: 'http://proxy.corp:8080' }, null],
      ['ws://relay.orca.dev/v1/host/control', { HTTPS_PROXY: 'http://proxy.corp:8080' }, null],
      [
        'wss://relay.orca.dev/v1/host/control',
        { HTTPS_PROXY: 'socks5://127.0.0.1:1080', ALL_PROXY: 'http://proxy.corp:8080' },
        null
      ],
      ['wss://relay.orca.dev/v1/host/control', { HTTPS_PROXY: 'http://proxy.corp:0' }, null],
      [
        'wss://relay.orca.dev/v1/host/control',
        { HTTPS_PROXY: 'http://upper:8080', https_proxy: 'http://lower:8080' },
        'http://lower:8080/'
      ],
      [
        'wss://relay.orca.dev/v1/host/control',
        { HTTPS_PROXY: 'proxy.corp:8080' },
        'http://proxy.corp:8080/'
      ],
      ['ws://relay.orca.dev/ws', { ALL_PROXY: 'http://all-proxy:3128' }, 'http://all-proxy:3128/'],
      // Implicit loopback bypass even when NO_PROXY is unset.
      ['wss://127.0.0.1:443/ws', { HTTPS_PROXY: 'http://proxy.corp:8080' }, null],
      ['wss://localhost:443/ws', { HTTPS_PROXY: 'http://proxy.corp:8080' }, null],
      ['wss://[::1]:443/ws', { HTTPS_PROXY: 'http://proxy.corp:8080' }, null],
      // Explicit NO_PROXY rules: leading dot, suffix, host:port, CIDR, wildcard.
      [
        'wss://a.corp.local/ws',
        { HTTPS_PROXY: 'http://proxy.corp:8080', NO_PROXY: '.corp.local' },
        null
      ],
      [
        'wss://corp.local/ws',
        { HTTPS_PROXY: 'http://proxy.corp:8080', NO_PROXY: '.corp.local' },
        null
      ],
      [
        'wss://relay.orca.dev:8443/ws',
        { HTTPS_PROXY: 'http://proxy.corp:8080', NO_PROXY: 'relay.orca.dev:8443' },
        null
      ],
      [
        'wss://relay.orca.dev:443/ws',
        { HTTPS_PROXY: 'http://proxy.corp:8080', NO_PROXY: 'relay.orca.dev:8443' },
        'http://proxy.corp:8080/'
      ],
      [
        'wss://10.20.30.40/ws',
        { HTTPS_PROXY: 'http://proxy.corp:8080', NO_PROXY: '10.0.0.0/8' },
        null
      ],
      ['wss://relay.orca.dev/ws', { HTTPS_PROXY: 'http://proxy.corp:8080', NO_PROXY: '*' }, null]
    ]
    for (const [target, env, expected] of cases) {
      expect(resolveEnvProxyUrlForWebSocket(target, env)?.href ?? null, target).toBe(expected)
    }
  })

  it('tunnels wss:// over HTTP CONNECT with Proxy-Authorization, TLS SNI, and strict cert verification', async () => {
    const tlsServer = await startWsEchoServer('relay.test')
    cleanups.push(tlsServer.close)
    const proxy = await startConnectProxy({ forwardPort: tlsServer.port })
    cleanups.push(proxy.close)

    const env = {
      HTTPS_PROXY: `http://alice%40corp:s3cr%3At@127.0.0.1:${proxy.port}`,
      NO_PROXY: 'localhost,127.0.0.1'
    }
    const ws = createEnvProxiedWebSocket(
      'wss://relay.test:443/v1/host/control',
      { ca: tlsServer.cert, rejectUnauthorized: true },
      env
    )
    cleanups.push(async () => ws.terminate())

    expect(await waitForOpenAndEcho(ws, 'hello-relay-tls')).toBe('hello-relay-tls')
    expect(proxy.connects).toEqual([
      {
        url: 'relay.test:443',
        host: 'relay.test:443',
        proxyAuthorization: `Basic ${Buffer.from('alice@corp:s3cr:t').toString('base64')}`
      }
    ])
    expect(tlsServer.seenServerNames).toEqual(['relay.test'])

    const badHostWs = createEnvProxiedWebSocket(
      'wss://wrong.test:443/v1/host/control',
      { ca: tlsServer.cert, rejectUnauthorized: true },
      env
    )
    expect((await waitForError(badHostWs)).message).toMatch(/hostname|altnames|cert/i)
  })

  it('verifies IP-literal wss:// targets against IP SAN rather than falling back to localhost', async () => {
    const ipServer = await startWsEchoServer('198.51.100.10')
    cleanups.push(ipServer.close)
    const localhostServer = await startWsEchoServer('localhost')
    cleanups.push(localhostServer.close)
    const ipProxy = await startConnectProxy({ forwardPort: ipServer.port })
    cleanups.push(ipProxy.close)
    const localhostProxy = await startConnectProxy({ forwardPort: localhostServer.port })
    cleanups.push(localhostProxy.close)

    const okWs = createEnvProxiedWebSocket(
      'wss://198.51.100.10:443/ws',
      { ca: ipServer.cert, rejectUnauthorized: true },
      { HTTPS_PROXY: `http://127.0.0.1:${ipProxy.port}` }
    )
    cleanups.push(async () => okWs.terminate())
    expect(await waitForOpenAndEcho(okWs, 'ip-ok')).toBe('ip-ok')

    const spoofedWs = createEnvProxiedWebSocket(
      'wss://198.51.100.10:443/ws',
      { ca: localhostServer.cert, rejectUnauthorized: true },
      { HTTPS_PROXY: `http://127.0.0.1:${localhostProxy.port}` }
    )
    expect((await waitForError(spoofedWs)).message).toMatch(/IP:|altnames|cert/i)
  })

  it('routes Relay control, Relay data, and Connector wake sockets through HTTP_PROXY while bypassing loopback', async () => {
    const wsServer = await startWsEchoServer()
    cleanups.push(wsServer.close)
    const proxy = await startConnectProxy({ forwardPort: wsServer.port })
    cleanups.push(proxy.close)

    withProcessProxyEnv({ HTTP_PROXY: `http://127.0.0.1:${proxy.port}` })

    const controlWs = createRelayControlSocket('ws://relay.test:8080/v1/host/control', 'jwt-123')
    cleanups.push(async () => controlWs.terminate())
    expect(await waitForOpenAndEcho(controlWs, 'control-ping')).toBe('control-ping')
    expect(wsServer.requests[0]?.headers.authorization).toBe('Bearer jwt-123')

    const transport = new CloudRelayTransport({
      cellUrl: 'http://relay.test:8080',
      relayHostId: 'host-1',
      generation: 1
    })
    cleanups.push(() => transport.stop())
    await transport.openConnection({
      connId: 'conn-1',
      connTicket: 'ticket-1',
      kind: 'invite',
      relayDeviceId: 'dev-1',
      attachDeadlineMs: 5_000
    })

    const wakeWs = createConnectorWakeSocket('ws://connector.test:8080/wake', {
      authorization: 'Bearer wake-tok'
    })
    cleanups.push(async () => wakeWs.terminate())
    await new Promise<void>((resolve, reject) => {
      wakeWs.on('open', () => resolve())
      wakeWs.on('error', reject)
    })

    expect(proxy.connects.map((entry) => entry.url)).toEqual([
      'relay.test:8080',
      'relay.test:8080',
      'connector.test:8080'
    ])

    const loopbackWs = createRelayControlSocket(
      `ws://127.0.0.1:${wsServer.port}/v1/host/control`,
      'jwt-loopback'
    )
    cleanups.push(async () => loopbackWs.terminate())
    expect(await waitForOpenAndEcho(loopbackWs, 'direct-ping')).toBe('direct-ping')
    expect(proxy.connects).toHaveLength(3)
  })

  it('tunnels Connector wake sockets through the app proxy without proxy environment variables', async () => {
    withProcessProxyEnv({})
    const server = await startWsEchoServer()
    cleanups.push(server.close)
    const proxy = await startConnectProxy({ forwardPort: server.port })
    cleanups.push(proxy.close)
    setNetworkProxySettingsSource(() => ({ httpProxyUrl: `http://127.0.0.1:${proxy.port}` }))
    cleanups.push(async () => setNetworkProxySettingsSource(null))

    const wake = createConnectorWakeSocket('ws://connector.invalid:8080/wake', {
      authorization: 'Bearer wake-tok'
    })
    cleanups.push(async () => wake.terminate())
    await new Promise<void>((resolve, reject) => {
      wake.on('open', resolve)
      wake.on('error', reject)
    })
    expect(proxy.connects.map((entry) => entry.url)).toEqual(['connector.invalid:8080'])
    expect(server.requests[0]?.headers.authorization).toBe('Bearer wake-tok')
  })

  it('fails fast on 407 proxy rejection without leaking credentials and closes the proxy socket', async () => {
    const proxy = await startConnectProxy({ rejectStatus: 407 })
    cleanups.push(proxy.close)

    const ws = createEnvProxiedWebSocket('wss://relay.test:443/v1/host/control', undefined, {
      HTTPS_PROXY: `http://secret-user:super-secret-pass@127.0.0.1:${proxy.port}`
    })

    const error = await waitForError(ws)
    expect(error.message).toContain('407')
    expect(error.message).not.toContain('secret-user')
    expect(error.message).not.toContain('super-secret-pass')
    await expect(proxy.clientSocketCloses[0]).resolves.toBeUndefined()
  })

  it('aborts and closes the proxy TCP socket when a hanging CONNECT is terminated or times out', async () => {
    const proxy = await startConnectProxy({ hang: true })
    cleanups.push(proxy.close)

    const abortedWs = createEnvProxiedWebSocket(
      'wss://relay.test:443/v1/host/control',
      { handshakeTimeout: 5_000 },
      { HTTPS_PROXY: `http://127.0.0.1:${proxy.port}` }
    )
    abortedWs.on('error', () => {})
    await proxy.firstConnect
    abortedWs.terminate()
    await expect(proxy.clientSocketCloses[0]).resolves.toBeUndefined()

    const timedOutWs = createEnvProxiedWebSocket(
      'wss://relay.test:443/v1/host/control',
      { handshakeTimeout: 100 },
      { HTTPS_PROXY: `http://127.0.0.1:${proxy.port}` }
    )
    expect((await waitForError(timedOutWs)).message).toMatch(/timed out/i)
    await expect(proxy.clientSocketCloses[1]).resolves.toBeUndefined()
  })

  function pairedConnection(endpoint: string): PairedRuntimeConnection {
    return {
      endpoint,
      hostPublicKeyB64: Buffer.alloc(32, 1).toString('base64'),
      credential: { kind: 'token', deviceToken: 'tok-1' }
    }
  }

  async function openPairedSockets(endpoint: string): Promise<void> {
    const connection = pairedConnection(endpoint)
    await new Promise<void>((resolve, reject) => {
      const opened = openRemoteRuntimeWebSocket(connection, {
        onOpen: (ws) => {
          if (opened.ok) {
            opened.socket.cleanup()
          }
          ws.terminate()
          resolve()
        },
        onClose: () => {},
        onError: (_ws, error) => reject(error),
        onFrame: () => {}
      })
      if (!opened.ok) {
        reject(opened.error)
      }
    })
    // An echo server accepts the upgrade but cannot complete the Orca handshake.
    await expect(
      sendRemoteRuntimeRequestOnSocket(connection, 'runtime.status', {}, 1_000)
    ).rejects.toThrow(/handshake/i)
    await expect(
      subscribeRemoteRuntimeTransport(connection, 'runtime.status', {}, 1_000, {
        onResponse: () => {},
        onError: () => {}
      })
    ).rejects.toThrow(/handshake/i)
  }

  describe('paired desktop routes', () => {
    afterEach(() => {
      vi.useRealTimers()
      setPairedRuntimeProxyResolver(null)
      setNetworkProxySettingsSource(null)
      setDefaultProxySessionResolver(null)
    })

    it('closes a pending CONNECT when the paired RPC is aborted', async () => {
      const proxy = await startConnectProxy({ hang: true })
      cleanups.push(proxy.close)
      setNetworkProxySettingsSource(() => ({ httpProxyUrl: `http://127.0.0.1:${proxy.port}` }))
      setPairedRuntimeProxyResolver((target, environmentId) =>
        lookupPairedRuntimeRoute(target, undefined, environmentId)
      )
      // The tunnel's own deadline must not be what closes the proxy socket.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const controller = new AbortController()
      const request = sendRemoteRuntimeRequestOnSocket(
        pairedConnection('ws://paired.example:6768/rpc'),
        'runtime.status',
        {},
        30_000,
        undefined,
        undefined,
        controller.signal
      )
      await proxy.firstConnect
      controller.abort(new Error('cancel paired request'))
      await expect(request).rejects.toThrow('cancel paired request')
      await expect(proxy.clientSocketCloses[0]).resolves.toBeUndefined()
    })

    it('tunnels private control, RPC and subscription dials without sending proxy credentials to the host', async () => {
      const server = await startWsEchoServer()
      cleanups.push(server.close)
      const proxy = await startConnectProxy({ forwardPort: server.port })
      cleanups.push(proxy.close)
      withProcessProxyEnv({ HTTP_PROXY: 'http://127.0.0.1:1' })
      setNetworkProxySettingsSource(() => ({
        httpProxyUrl: `http://user:pw@127.0.0.1:${proxy.port}`
      }))
      setPairedRuntimeProxyResolver((target, environmentId) =>
        lookupPairedRuntimeRoute(target, undefined, environmentId)
      )
      await openPairedSockets('ws://192.168.1.42:6768/rpc')
      expect(proxy.connects.map((c) => c.url)).toEqual(Array(3).fill('192.168.1.42:6768'))
      expect(proxy.connects.every((c) => c.proxyAuthorization === 'Basic dXNlcjpwdw==')).toBe(true)
      expect(server.requests.map((r) => r.url)).toEqual(['/rpc', '/rpc', '/rpc'])
      expect(server.requests.every((r) => !r.headers['proxy-authorization'])).toBe(true)
    })

    it('rechecks the system proxy for each Tailscale dial and verifies the target IP certificate', async () => {
      const server = await startWsEchoServer('100.64.1.2')
      cleanups.push(server.close)
      const proxy = await startConnectProxy({ forwardPort: server.port })
      cleanups.push(proxy.close)
      const denied = await startConnectProxy({ rejectStatus: 407 })
      cleanups.push(denied.close)
      withProcessProxyEnv({})
      let port = proxy.port
      const resolveProxy = async (origin: string) => {
        if (origin !== 'https://100.64.1.2:6768/') {
          throw new Error('Unexpected proxy resolution target')
        }
        return `PROXY 127.0.0.1:${port}`
      }
      setDefaultProxySessionResolver(() => ({ resolveProxy, setProxy: async () => {} }))
      setPairedRuntimeProxyResolver((target, environmentId) =>
        lookupPairedRuntimeRoute(target, undefined, environmentId)
      )
      const endpoint = 'wss://100.64.1.2:6768/rpc?private=value'
      const ws = createPairedRuntimeWebSocket(endpoint, { ca: server.cert })
      cleanups.push(async () => ws.terminate())
      expect(await waitForOpenAndEcho(ws, 'first')).toBe('first')
      ws.terminate()
      expect((await waitForError(createPairedRuntimeWebSocket(endpoint, {}))).message).toMatch(
        /certificate|verify/i
      )
      port = denied.port
      expect(
        (await waitForError(createPairedRuntimeWebSocket(endpoint, { ca: server.cert }))).message
      ).toMatch(/407/)
      expect(denied.connects.map((c) => c.url)).toEqual(['100.64.1.2:6768'])
      expect(server.requests).toHaveLength(1)
    })

    it('keeps paired loopback WebSockets direct even when the proxy requests loopback', async () => {
      setPairedRuntimeProxyResolver((target, environmentId) =>
        lookupPairedRuntimeRoute(target, undefined, environmentId)
      )
      const wsServer = await startWsEchoServer()
      cleanups.push(wsServer.close)
      const proxy = await startConnectProxy({ rejectStatus: 403 })
      cleanups.push(proxy.close)

      // <-loopback> ensures createEnvProxiedWebSocket would route 127.0.0.1 through the rejecting proxy.
      withProcessProxyEnv({
        HTTP_PROXY: `http://127.0.0.1:${proxy.port}`,
        NO_PROXY: '<-loopback>'
      })

      const endpoint = `ws://127.0.0.1:${wsServer.port}/rpc`
      expect(resolveEnvProxyUrlForWebSocket(endpoint)?.href).toBe(`http://127.0.0.1:${proxy.port}/`)
      await openPairedSockets(endpoint)
      expect(wsServer.requests).toHaveLength(3)
      expect(proxy.connects).toEqual([])
    })
  })

  it('routes each dial as it opens: tunnels when the resolver names a proxy, else dials directly', async () => {
    const tlsServer = await startWsEchoServer('127.0.0.1')
    cleanups.push(tlsServer.close)
    const proxy = await startConnectProxy({ forwardPort: tlsServer.port })
    cleanups.push(proxy.close)
    withProcessProxyEnv({})

    let route: WebSocketRoute | null = {
      proxy: new URL(`http://127.0.0.1:${proxy.port}`),
      directFallback: false
    }
    const targets: string[] = []
    const agent = new RoutedWebSocketAgent({
      secure: true,
      resolveProxy: async (target) => {
        targets.push(target.href)
        return route
      }
    })
    const url = `wss://127.0.0.1:${tlsServer.port}/v1/host/control`
    const tunneled = createEnvProxiedWebSocket(url, { agent, ca: tlsServer.cert })
    cleanups.push(async () => tunneled.terminate())
    expect(await waitForOpenAndEcho(tunneled, 'via-proxy')).toBe('via-proxy')
    expect(proxy.connects.map((connect) => connect.url)).toEqual([`127.0.0.1:${tlsServer.port}`])

    // The same agent follows a route change on its next dial, with no new agent.
    route = null
    const direct = createEnvProxiedWebSocket(url, { agent, ca: tlsServer.cert })
    cleanups.push(async () => direct.terminate())
    expect(await waitForOpenAndEcho(direct, 'direct')).toBe('direct')
    expect(proxy.connects).toHaveLength(1)
    expect(targets).toEqual([
      `wss://127.0.0.1:${tlsServer.port}/`,
      `wss://127.0.0.1:${tlsServer.port}/`
    ])

    // Direct dials still verify the certificate.
    const untrusted = createEnvProxiedWebSocket(url, { agent })
    expect((await waitForError(untrusted)).message).toMatch(/self.signed|certificate|verify/i)
  })

  it('resumes TLS sessions across direct dials and fails a dial whose route lookup fails', async () => {
    const tlsServer = await startWsEchoServer('127.0.0.1')
    cleanups.push(tlsServer.close)
    const agent = new RoutedWebSocketAgent({ secure: true, resolveProxy: async () => null })
    const dial = (): Promise<TLSSocket> =>
      new Promise((resolve, reject) => {
        agent.createConnection(
          { host: '127.0.0.1', port: tlsServer.port, ca: tlsServer.cert },
          (error: Error | null, stream: Duplex) => {
            if (error) {
              reject(error)
              return
            }
            if (!(stream instanceof TLSSocket)) {
              reject(new Error('Expected a TLS socket from a direct secure dial'))
              return
            }
            cleanups.push(async () => void stream.destroy())
            resolve(stream)
          }
        )
      })
    const first = await dial()
    // TLS 1.3 tickets arrive after the handshake; wait for one before dialing again.
    await new Promise((resolve) => first.once('session', resolve))
    first.destroy()
    const second = await dial()
    await new Promise((resolve) => second.once('secureConnect', resolve))
    expect(second.isSessionReused()).toBe(true)

    const failing = new RoutedWebSocketAgent({
      secure: true,
      resolveProxy: async () => {
        throw new Error('route_lookup_failed')
      }
    })
    const ws = createEnvProxiedWebSocket(`wss://127.0.0.1:${tlsServer.port}/`, {
      agent: failing,
      ca: tlsServer.cert
    })
    expect((await waitForError(ws)).message).toBe('route_lookup_failed')
  })

  it('routes relay control and data sockets through the app proxy resolver', async () => {
    const wsServer = await startWsEchoServer()
    cleanups.push(wsServer.close)
    const proxy = await startConnectProxy({ forwardPort: wsServer.port })
    cleanups.push(proxy.close)
    withProcessProxyEnv({})
    const routes = createRelayNetworkRoutes(async () => ({
      proxy: new URL(`http://127.0.0.1:${proxy.port}`),
      directFallback: false
    }))

    const control = routes.createControlSocket(`ws://127.0.0.1:${wsServer.port}/control`, 'jwt')
    cleanups.push(async () => control.terminate())
    expect(await waitForOpenAndEcho(control, 'control')).toBe('control')
    const data = routes.createDataSocket(`ws://127.0.0.1:${wsServer.port}/data`, { 'x-probe': '1' })
    cleanups.push(async () => data.terminate())
    expect(await waitForOpenAndEcho(data, 'data')).toBe('data')

    expect(proxy.connects).toHaveLength(2)
    expect(wsServer.requests.map((request) => request.headers.authorization)).toEqual([
      'Bearer jwt',
      undefined
    ])
    expect(wsServer.requests[1]?.headers['x-probe']).toBe('1')
  })

  it('falls back to a direct dial when a tunnel on an OS-sourced route fails, and stays strict otherwise', async () => {
    const tlsServer = await startWsEchoServer('127.0.0.1')
    cleanups.push(tlsServer.close)
    // An intercepting proxy: it tunnels to a server whose certificate this client does not trust.
    const interceptor = await startWsEchoServer('127.0.0.1')
    cleanups.push(interceptor.close)
    const loginProxy = await startConnectProxy({ rejectStatus: 407 })
    cleanups.push(loginProxy.close)
    const interceptingProxy = await startConnectProxy({ forwardPort: interceptor.port })
    cleanups.push(interceptingProxy.close)
    withProcessProxyEnv({})
    const url = `wss://127.0.0.1:${tlsServer.port}/v1/host/control`
    const dial = (proxy: string, directFallback: boolean): WebSocket => {
      const agent = new RoutedWebSocketAgent({
        secure: true,
        resolveProxy: async () => ({ proxy: new URL(proxy), directFallback })
      })
      const ws = createEnvProxiedWebSocket(url, { agent, ca: tlsServer.cert })
      cleanups.push(async () => ws.terminate())
      return ws
    }

    const cases = [
      ['407', `http://127.0.0.1:${loginProxy.port}`],
      ['refused', 'http://127.0.0.1:1'],
      ['tls', `http://127.0.0.1:${interceptingProxy.port}`]
    ] as const
    for (const [label, proxy] of cases) {
      expect(await waitForOpenAndEcho(dial(proxy, true), label)).toBe(label)
      expect((await waitForError(dial(proxy, false))).message).toMatch(
        /407|ECONNREFUSED|certificate|self.signed|verify/i
      )
    }
    expect(loginProxy.connects).toHaveLength(2)
    expect(interceptingProxy.connects).toHaveLength(2)
    expect(tlsServer.requests).toHaveLength(3)
  })

  // Fallback (OS-sourced) routes race the tunnel against a direct dial after the budget.
  const raceAgent = (proxyPort: number) =>
    new RoutedWebSocketAgent({
      secure: true,
      resolveProxy: async () => ({
        proxy: new URL(`http://127.0.0.1:${proxyPort}`),
        directFallback: true
      })
    })

  it(
    'proxy-only network: a slow tunnel still connects through the proxy when the direct dial fails, and nothing is skipped',
    async () => {
      const tlsServer = await startWsEchoServer('relay.test')
      cleanups.push(tlsServer.close)
      const slow = await startConnectProxy({
        forwardPort: tlsServer.port,
        delayMs: FALLBACK_TUNNEL_BUDGET_MS + 1_000
      })
      cleanups.push(slow.close)
      withProcessProxyEnv({})
      const agent = raceAgent(slow.port)
      // relay.test does not resolve: only the proxy reaches it.
      const url = 'wss://relay.test:443/v1/host/control'
      for (const label of ['first', 'second']) {
        const ws = createEnvProxiedWebSocket(url, { agent, ca: tlsServer.cert })
        cleanups.push(async () => ws.terminate())
        expect(await waitForOpenAndEcho(ws, label)).toBe(label)
      }
      // The second dial went through the proxy again: no skip was recorded.
      expect(slow.connects).toHaveLength(2)
    },
    // Each dial waits out the real slow CONNECT (budget + 1 s).
    20_000
  )

  it(
    'direct wins over a hanging tunnel: the loser is closed and the proxy is dialled around, until a direct dial fails',
    async () => {
      const tlsServer = await startWsEchoServer('127.0.0.1')
      cleanups.push(tlsServer.close)
      const hanging = await startConnectProxy({ hang: true })
      cleanups.push(hanging.close)
      withProcessProxyEnv({})
      const agent = raceAgent(hanging.port)
      const dial = (url: string): WebSocket => {
        const ws = createEnvProxiedWebSocket(url, { agent, ca: tlsServer.cert })
        cleanups.push(async () => ws.terminate())
        return ws
      }
      const reachable = `wss://127.0.0.1:${tlsServer.port}/v1/host/control`

      expect(await waitForOpenAndEcho(dial(reachable), 'direct')).toBe('direct')
      expect(hanging.connects).toHaveLength(1)
      // The losing tunnel is torn down, not left hanging on the proxy.
      await hanging.clientSocketCloses[0]

      // Skipped now: straight to direct, the proxy is not asked.
      expect(await waitForOpenAndEcho(dial(reachable), 'skipped')).toBe('skipped')
      expect(hanging.connects).toHaveLength(1)

      // A direct dial that fails clears the skip and tries the proxy in the same dial.
      const unreachable = dial('wss://relay.test:443/v1/host/control')
      unreachable.on('error', () => {})
      await vi.waitFor(() => expect(hanging.connects).toHaveLength(2))
      unreachable.terminate()
      // And the next dial to the reachable host asks the proxy first again.
      const again = dial(reachable)
      await vi.waitFor(() => expect(hanging.connects).toHaveLength(3))
      expect(await waitForOpenAndEcho(again, 'retried')).toBe('retried')
    },
    // Two dials each wait out the real 3 s tunnel budget before the direct dial starts.
    20_000
  )

  it('forgets skipped proxies on request (proxy settings or network changed)', async () => {
    const tlsServer = await startWsEchoServer('127.0.0.1')
    cleanups.push(tlsServer.close)
    const refusing = await startConnectProxy({ rejectStatus: 503 })
    cleanups.push(refusing.close)
    withProcessProxyEnv({})
    const agent = raceAgent(refusing.port)
    const url = `wss://127.0.0.1:${tlsServer.port}/v1/host/control`
    const open = async (label: string) => {
      const ws = createEnvProxiedWebSocket(url, { agent, ca: tlsServer.cert })
      cleanups.push(async () => ws.terminate())
      expect(await waitForOpenAndEcho(ws, label)).toBe(label)
    }
    await open('first')
    await open('skipped')
    expect(refusing.connects).toHaveLength(1)
    agent.forgetFailedProxies()
    await open('forgotten')
    expect(refusing.connects).toHaveLength(2)
  })

  it(
    'a skipped proxy is tried again after the budget when the direct dial hangs, and a tunnel win clears the skip',
    async () => {
      const tlsServer = await startWsEchoServer('127.0.0.1')
      cleanups.push(tlsServer.close)
      // Accepts TCP and never answers TLS: a direct dial that hangs.
      const blackholeSockets: Socket[] = []
      let blackholeCloses = 0
      const blackhole = createNetServer((socket) => {
        blackholeSockets.push(socket)
        socket.on('error', () => {})
        // Read and drop the ClientHello, so the client's close reaches this side.
        socket.resume()
        socket.once('close', () => (blackholeCloses += 1))
      })
      await new Promise<void>((resolve) => blackhole.listen(0, '127.0.0.1', resolve))
      cleanups.push(async () => {
        for (const socket of blackholeSockets) {
          socket.destroy()
        }
        await new Promise<void>((resolve) => blackhole.close(() => resolve()))
      })
      const proxyOptions: { forwardPort: number; rejectStatus?: number } = {
        forwardPort: tlsServer.port,
        rejectStatus: 503
      }
      const proxy = await startConnectProxy(proxyOptions)
      cleanups.push(proxy.close)
      withProcessProxyEnv({})
      const agent = raceAgent(proxy.port)
      const open = async (url: string, label: string) => {
        const ws = createEnvProxiedWebSocket(url, { agent, ca: tlsServer.cert })
        cleanups.push(async () => ws.terminate())
        expect(await waitForOpenAndEcho(ws, label)).toBe(label)
      }
      const reachable = `wss://127.0.0.1:${tlsServer.port}/v1/host/control`

      // The proxy refuses, direct wins: skipped.
      await open(reachable, 'skip-set')
      expect(proxy.connects).toHaveLength(1)
      // The proxy works again; a host whose direct dial hangs goes through it after the budget.
      delete proxyOptions.rejectStatus
      await open(`wss://127.0.0.1:${listeningPort(blackhole)}/v1/host/control`, 'tunnel-won')
      expect(proxy.connects).toHaveLength(2)
      // The hanging direct socket was closed, and the skip is gone: the next dial asks the proxy.
      expect(blackholeSockets).toHaveLength(1)
      await vi.waitFor(() => expect(blackholeCloses).toBe(1))
      await open(reachable, 'proxy-again')
      expect(proxy.connects).toHaveLength(3)
    },
    // The second dial waits out the real 3 s budget before the tunnel starts.
    20_000
  )
})
