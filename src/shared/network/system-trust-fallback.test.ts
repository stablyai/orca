import { generateKeyPairSync, sign, type KeyPairKeyObjectResult } from 'node:crypto'
import { once } from 'node:events'
import { createServer as createHttpServer } from 'node:http'
import {
  createServer as createHttpsServer,
  request as httpsRequest,
  type Server as HttpsServer
} from 'node:https'
import { connect, createServer, type Socket } from 'node:net'
import * as tls from 'node:tls'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  listen,
  oid,
  tlv,
  type Cleanups
} from '../../main/network/node-env-proxy-fetch.test-fixture'
import {
  dialWithSystemTrust,
  setSystemTrustFallback,
  SystemTrustHttpsAgent,
  whenSecure
} from './system-trust-fallback'
import { createEnvProxiedWebSocket } from './websocket/env-proxy-websocket-agent'
import { openHttpConnectTunnel } from './websocket/http-connect-tunnel'
import { RoutedWebSocketAgent } from './websocket/routed-websocket-agent'

type Name = { name: string; keys: KeyPairKeyObjectResult }

const named = (name: string): Name => ({
  name,
  keys: generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
})
// The DNS name is what the limited copy forbids; its limits say nothing about addresses.
const LOCALHOST = Buffer.concat([
  tlv(0x87, Buffer.from([127, 0, 0, 1])),
  tlv(0x82, Buffer.from('site.test'))
])

function issue(
  subject: Name,
  issuer: Name,
  options: { leafFor?: Buffer; expired?: boolean; onlyFor?: string } = {}
): string {
  const algorithm = tlv(0x30, oid('1.2.840.10045.4.3.2'))
  const dn = ({ name }: Name): Buffer =>
    tlv(0x30, tlv(0x31, tlv(0x30, oid('2.5.4.3'), tlv(0x0c, Buffer.from(name)))))
  const critical = Buffer.from([1, 1, 0xff])
  const extensions = options.leafFor
    ? [tlv(0x30, oid('2.5.29.17'), tlv(0x04, tlv(0x30, options.leafFor)))]
    : [tlv(0x30, oid('2.5.29.19'), critical, tlv(0x04, tlv(0x30, critical)))]
  if (options.onlyFor) {
    const permitted = tlv(0xa0, tlv(0x30, tlv(0x82, Buffer.from(options.onlyFor))))
    extensions.push(tlv(0x30, oid('2.5.29.30'), critical, tlv(0x04, tlv(0x30, permitted))))
  }
  const tbs = tlv(
    0x30,
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, Buffer.from([1])),
    algorithm,
    dn(issuer),
    tlv(
      0x30,
      tlv(0x17, Buffer.from('200101000000Z')),
      tlv(0x17, Buffer.from(options.expired ? '210101000000Z' : '491231235959Z'))
    ),
    dn(subject),
    subject.keys.publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, tlv(0x30, ...extensions))
  )
  const signature = tlv(0x03, Buffer.from([0]), sign('sha256', tbs, issuer.keys.privateKey))
  const body = tlv(0x30, tbs, algorithm, signature)
    .toString('base64')
    .match(/.{1,64}/g)!
    .join('\n')
  return `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`
}

const builtIn = named('Built-in Root')
const copied = named('Copied Root')
const company = named('Company Root')
const retired = named('Retired Root')
const unknown = named('Unknown Root')
const companyIssuing = named('Company Issuing')
const shared = named('Shared Issuing')
const limited = named('Limited Issuing')
const unsent = named('Unsent Issuing')
const renewed = named('Renewed Issuing')
const site = named('site')
const leaf = (issuer: Name, options = {}): string =>
  issue(site, issuer, { leafFor: LOCALHOST, ...options })
const root = (name: Name): string => issue(name, name)

const companyChain = [leaf(companyIssuing), issue(companyIssuing, company)]
const systemOnly = [
  root(company),
  issue(copied, retired),
  issue(shared, retired),
  issue(limited, company, { onlyFor: '.example.org' }),
  issue(unsent, builtIn),
  issue(renewed, builtIn)
]
const defaultCerts = tls.getCACertificates('default')
const cleanups: Cleanups = []
const key = String(site.keys.privateKey.export({ type: 'pkcs8', format: 'pem' }))
let server: HttpsServer
let port: number

beforeAll(async () => {
  const nodeList = [root(builtIn), root(copied)]
  tls.setDefaultCACertificates(nodeList)
  const combined = tls.createSecureContext({ ca: [...nodeList, ...systemOnly] })
  setSystemTrustFallback(() => combined)
  server = createHttpsServer({ key, cert: companyChain.join('') })
  new WebSocketServer({ server })
  port = await listen(server, cleanups)
})

afterAll(async () => {
  tls.setDefaultCACertificates(defaultCerts)
  setSystemTrustFallback(() => undefined)
  await Promise.all(cleanups.map((cleanup) => cleanup()))
})

describe('certificate chains', () => {
  const expired = { expired: true }
  const wrongName = { leafFor: tlv(0x82, Buffer.from('other.test')) }
  // The last column counts the connections: a second one only where Node's own list fails.
  it.each<[string, string[], string, number]>([
    ['built-in root, system copy leads nowhere', [leaf(copied)], 'trusted', 1],
    [
      'intermediate, system copy leads nowhere',
      [leaf(shared), issue(shared, builtIn)],
      'trusted',
      1
    ],
    [
      'intermediate, system copy has limits',
      [leaf(limited), issue(limited, builtIn)],
      'trusted',
      1
    ],
    ['company', companyChain, 'trusted', 2],
    ['company with its root', [...companyChain, root(company)], 'trusted', 2],
    ['only the system has the intermediate', [leaf(unsent)], 'trusted', 2],
    [
      'the system has the renewed intermediate',
      [leaf(renewed), issue(renewed, builtIn, expired)],
      'trusted',
      2
    ],
    ['nobody has the intermediate', [leaf(companyIssuing)], 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 2],
    ['company, expired', [leaf(companyIssuing, expired), companyChain[1]!], 'CERT_HAS_EXPIRED', 2],
    [
      'company, wrong name',
      [leaf(companyIssuing, wrongName), companyChain[1]!],
      'ERR_TLS_CERT_ALTNAME_INVALID',
      2
    ],
    ['unknown', [leaf(unknown)], 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 2],
    ['unknown with its root', [leaf(unknown), root(unknown)], 'SELF_SIGNED_CERT_IN_CHAIN', 2]
  ])('%s', async (_name, chain, expected, connections) => {
    server.setSecureContext({ key, cert: chain.join('') })
    let dialed = 0
    const open = new AbortController().signal
    const result = await new Promise((resolve) => {
      dialWithSystemTrust<tls.TLSSocket>(
        (secureContext, done) => {
          dialed += 1
          whenSecure(tls.connect({ host: '127.0.0.1', port, secureContext }), done, open)
        },
        (error, socket) => {
          socket.destroy()
          resolve(error ? Reflect.get(error, 'code') : 'trusted')
        }
      )
    })
    expect([result, dialed]).toEqual([expected, connections])
  })
})

const tunnelTo = (proxyUrl: string, done: (error: Error | null) => void, timeoutMs?: number) =>
  openHttpConnectTunnel(
    {
      proxyUrl: new URL(proxyUrl),
      isSecure: true,
      targetHost: '127.0.0.1',
      targetPort: port,
      options: { host: '127.0.0.1', port },
      timeoutMs
    },
    done
  )

it('asks a proxy with an unknown certificate twice, and not again for the target', async () => {
  const proxy = createHttpsServer({ key, cert: leaf(unknown) })
  let connections = 0
  proxy.on('connection', () => (connections += 1))
  const proxyUrl = `https://127.0.0.1:${await listen(proxy, cleanups)}`
  const error = await new Promise((resolve) => tunnelTo(proxyUrl, resolve))
  expect(error).toMatchObject({ code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' })
  expect(connections).toBe(2)
})

describe('cancelling an open handshake closes it and dials no more', () => {
  const ignore = (): void => undefined
  const webSocket = (silent: number): { agent: RoutedWebSocketAgent; socket: WebSocket } => {
    const agent = new RoutedWebSocketAgent({ secure: true, resolveProxy: async () => null })
    const socket = createEnvProxiedWebSocket(`wss://127.0.0.1:${silent}/`, { agent })
    socket.on('error', ignore)
    return { agent, socket }
  }

  // Each starts a dial to a peer that never answers, and returns what cancels it.
  it.each<[string, (silent: number) => () => void]>([
    [
      'WebSocket',
      (silent) => {
        const { socket } = webSocket(silent)
        return () => socket.terminate()
      }
    ],
    [
      'WebSocket agent',
      (silent) => {
        const { agent } = webSocket(silent)
        return () => agent.destroy()
      }
    ],
    [
      'HTTPS agent',
      (silent) => {
        const agent = new SystemTrustHttpsAgent()
        httpsRequest({ host: '127.0.0.1', port: silent, agent }).on('error', ignore).end()
        return () => agent.destroy()
      }
    ],
    ['HTTPS proxy', (silent) => tunnelTo(`https://127.0.0.1:${silent}`, ignore)],
    [
      'HTTPS proxy, by the CONNECT timeout',
      (silent) => {
        tunnelTo(`https://127.0.0.1:${silent}`, ignore, 100)
        return ignore
      }
    ],
    ['target behind a proxy', (silent) => tunnelTo(`http://127.0.0.1:${silent}`, ignore)]
  ])(
    '%s',
    async (_name, start) => {
      let connections = 0
      let closed = ignore
      let heard = ignore
      const sawHandshake = new Promise<void>((resolve) => (heard = resolve))
      const sawClose = new Promise<void>((resolve) => (closed = resolve))
      const silent = createServer((socket) => {
        connections += 1
        socket.on('error', ignore).on('close', closed)
        socket.on('data', (data) => {
          if (data.toString('latin1').startsWith('CONNECT')) {
            socket.write('HTTP/1.1 200 OK\r\n\r\n')
          } else {
            heard()
          }
        })
      })
      await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
      const address = silent.address()
      const silentPort = typeof address === 'object' && address ? address.port : 0
      const cancel = start(silentPort)
      await sawHandshake
      cancel()
      await sawClose
      // A second dial would have started before the close was seen, so it would be accepted before this one.
      const last = connect(silentPort, '127.0.0.1')
      await once(silent, 'connection')
      expect(connections).toBe(2)
      last.destroy()
      silent.close()
      // Well below the 15 seconds after which a forgotten dial ends by itself.
    },
    5_000
  )
})

it('opens secure WebSockets that need the system list, direct and through both kinds of proxy', async () => {
  server.setSecureContext({ key, cert: companyChain.join('') })
  const tunnel = (_request: unknown, client: Socket): void => {
    const upstream = connect(port, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 OK\r\n\r\n')
      upstream.pipe(client).pipe(upstream)
    })
    upstream.on('error', () => client.destroy())
    client.on('error', () => upstream.destroy())
  }
  const plainProxy = createHttpServer().on('connect', tunnel)
  const secureProxy = createHttpsServer({ key, cert: companyChain.join('') }).on('connect', tunnel)
  const routes = [
    null,
    `http://127.0.0.1:${await listen(plainProxy, cleanups)}`,
    `https://127.0.0.1:${await listen(secureProxy, cleanups)}`
  ]
  const open = (proxy: string | null, options = {}, directFallback = false): Promise<unknown> => {
    const route = proxy === null ? null : { proxy: new URL(proxy), directFallback }
    const agent = new RoutedWebSocketAgent({ secure: true, resolveProxy: async () => route })
    const socket = createEnvProxiedWebSocket(`wss://127.0.0.1:${port}/`, { agent, ...options })
    return new Promise((resolve) => {
      socket.once('open', () => {
        socket.terminate()
        resolve('open')
      })
      socket.once('error', (error) => resolve(Reflect.get(error, 'code')))
    })
  }

  for (const route of routes) {
    await expect(open(route), String(route)).resolves.toBe('open')
  }
  // The race with a direct dial takes a tunnel whose handshake is already done.
  await expect(open(routes[1]!, {}, true)).resolves.toBe('open')
  // A list the caller brings is never widened.
  await expect(open(null, { ca: root(builtIn) })).resolves.toBe('UNABLE_TO_GET_ISSUER_CERT_LOCALLY')
})
