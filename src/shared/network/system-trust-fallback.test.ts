import { generateKeyPairSync, sign, type KeyPairKeyObjectResult } from 'node:crypto'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https'
import { connect, type Socket } from 'node:net'
import * as tls from 'node:tls'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocketServer } from 'ws'
import {
  listen,
  oid,
  tlv,
  type Cleanups
} from '../../main/network/node-env-proxy-fetch.test-fixture'
import { dialWithSystemTrust, setSystemTrustFallback, whenSecure } from './system-trust-fallback'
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
  const combined = [...nodeList, ...systemOnly]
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
  ])('%s', async (name, chain, expected, connections) => {
    server.setSecureContext({ key, cert: chain.join('') })
    let dialed = 0
    const result = await new Promise((resolve) => {
      dialWithSystemTrust<tls.TLSSocket>(
        name,
        (secureContext, done) => {
          dialed += 1
          whenSecure(tls.connect({ host: '127.0.0.1', port, secureContext }), done)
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

it('goes back to the Node list when a remembered host fails with the system list', async () => {
  const dial = (chain: string[]): Promise<string> => {
    server.setSecureContext({ key, cert: chain.join('') })
    return new Promise((resolve) => {
      dialWithSystemTrust<tls.TLSSocket>(
        'remembered',
        (secureContext, done) =>
          whenSecure(tls.connect({ host: '127.0.0.1', port, secureContext }), done),
        (error, socket) => {
          socket.destroy()
          resolve(error ? 'refused' : 'trusted')
        }
      )
    })
  }
  const limitedChain = [leaf(limited), issue(limited, builtIn)]
  await expect(dial(companyChain)).resolves.toBe('trusted')
  // The system's limited copy may refuse this one once, but must not keep doing so.
  await dial(limitedChain)
  await expect(dial(limitedChain)).resolves.toBe('trusted')
})

it('cancels a tunnel that is still in its TLS handshake', async () => {
  const silent = createHttpServer().on('connect', (_request, client: Socket) => {
    client.write('HTTP/1.1 200 OK\r\n\r\n')
    client.once('data', () => cancel())
  })
  const proxyUrl = new URL(`http://127.0.0.1:${await listen(silent, cleanups)}`)
  const options = { host: '127.0.0.1', port }
  let cancel = (): void => undefined
  const error = await new Promise<Error | null>((resolve) => {
    cancel = openHttpConnectTunnel(
      { proxyUrl, isSecure: true, targetHost: '127.0.0.1', targetPort: port, options },
      resolve
    )
  })
  expect(error?.name).toBe('AbortError')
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

  // The second round dials each remembered host.
  for (const route of [...routes, ...routes]) {
    await expect(open(route), String(route)).resolves.toBe('open')
  }
  // The race with a direct dial takes a tunnel whose handshake is already done.
  await expect(open(routes[1]!, {}, true)).resolves.toBe('open')
  // A list the caller brings is never widened.
  await expect(open(null, { ca: root(builtIn) })).resolves.toBe('UNABLE_TO_GET_ISSUER_CERT_LOCALLY')
})
