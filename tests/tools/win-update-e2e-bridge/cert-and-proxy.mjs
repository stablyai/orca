// Controlled HTTPS MITM proxy and GitHub Releases feed simulator for real packaged Windows updater E2E tests.
// Intercepts github.com, api.github.com, and objects.githubusercontent.com via HTTP CONNECT so unmodified
// signed clients (including production SignPath stable builds) talk only to local test artifacts.

import { createReadStream, mkdtempSync, rmSync, statSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { createRequire } from 'node:module'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import {
  generateEphemeralCerts,
  installTrustedRootCaWindows,
  removeTrustedRootCaWindows
} from './ephemeral-ca.mjs'

const INTERCEPTED_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com'
])

function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function buildAtomXml(releases) {
  const entries = releases.map((release) => {
    const tag = release.tag
    const updated = release.publishedAt ?? new Date().toISOString()
    return [
      '  <entry>',
      `    <id>tag:github.com,2008:Repository/0/${escapeXml(tag)}</id>`,
      `    <updated>${escapeXml(updated)}</updated>`,
      `    <link rel="alternate" type="text/html" href="https://github.com/stablyai/orca/releases/tag/${escapeXml(tag)}"/>`,
      `    <title>${escapeXml(tag)}</title>`,
      '  </entry>'
    ].join('\n')
  })
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    '  <title>Orca E2E Controlled Releases</title>',
    ...entries,
    '</feed>'
  ].join('\n')
}

function buildRestReleases(releases, page, perPage) {
  const start = (page - 1) * perPage
  return releases.slice(start, start + perPage).map((release) => ({
    tag_name: release.tag,
    name: release.name ?? release.tag,
    draft: false,
    prerelease: Boolean(release.prerelease),
    published_at: release.publishedAt ?? new Date().toISOString(),
    html_url: `https://github.com/stablyai/orca/releases/tag/${encodeURIComponent(release.tag)}`,
    assets: Object.keys(release.assets ?? {}).map((name) => ({ name }))
  }))
}

function parseSingleRangeHeader(rangeHeader, totalSize) {
  const raw = String(rangeHeader).trim()
  if (!raw.toLowerCase().startsWith('bytes=')) {
    return { kind: 'invalid' }
  }
  const spec = raw.slice('bytes='.length).trim()
  if (spec.includes(',')) {
    return { kind: 'multi' }
  }
  const match = /^(\d*)-(\d*)$/.exec(spec)
  if (!match || (match[1] === '' && match[2] === '')) {
    return { kind: 'invalid' }
  }
  let start
  let end
  if (match[1] === '') {
    const suffixLength = Number(match[2])
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return { kind: 'unsatisfiable' }
    }
    start = Math.max(0, totalSize - suffixLength)
    end = totalSize - 1
  } else {
    start = Number(match[1])
    end = match[2] === '' ? totalSize - 1 : Math.min(Number(match[2]), totalSize - 1)
  }
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start >= totalSize ||
    end < start
  ) {
    return { kind: 'unsatisfiable' }
  }
  return { kind: 'ok', start, end }
}

function serveBufferOrFile({ req, res, asset, contentType, record }) {
  const isHead = req.method === 'HEAD'
  const totalSize =
    asset.content !== undefined ? Buffer.byteLength(asset.content) : statSync(asset.filePath).size
  const rangeHeader = req.headers.range

  if (rangeHeader) {
    const parsed = parseSingleRangeHeader(rangeHeader, totalSize)
    if (parsed.kind === 'multi') {
      record(501, 0)
      res.writeHead(501, { 'Content-Type': 'text/plain' })
      res.end('Multi-range requests are not supported')
      return
    }
    if (parsed.kind !== 'ok') {
      record(416, 0)
      res.writeHead(416, { 'Content-Range': `bytes */${totalSize}` })
      res.end()
      return
    }
    const { start, end } = parsed
    const chunkLen = end - start + 1
    res.writeHead(206, {
      'Content-Type': contentType,
      'Content-Length': String(chunkLen),
      'Content-Range': `bytes ${start}-${end}/${totalSize}`,
      'Accept-Ranges': 'bytes'
    })
    if (isHead) {
      record(206, 0)
      res.end()
      return
    }
    record(206, chunkLen)
    if (asset.content !== undefined) {
      const buf = Buffer.isBuffer(asset.content)
        ? asset.content
        : Buffer.from(asset.content, 'utf8')
      res.end(buf.subarray(start, end + 1))
    } else {
      createReadStream(asset.filePath, { start, end }).pipe(res)
    }
    return
  }

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': String(totalSize),
    'Accept-Ranges': 'bytes'
  })
  if (isHead) {
    record(200, 0)
    res.end()
    return
  }
  record(200, totalSize)
  if (asset.content !== undefined) {
    res.end(asset.content)
  } else {
    createReadStream(asset.filePath).pipe(res)
  }
}

export async function startControlledFeedProxy({ installCa = false, certDir = null } = {}) {
  const ownCertDir = certDir ?? mkdtempSync(path.join(tmpdir(), 'orca-e2e-certs-'))
  const certs = generateEphemeralCerts(ownCertDir)
  const installedThumbprint = installCa ? installTrustedRootCaWindows(certs.caCrtPath) : null

  let scenario = { releases: [] }
  let requests = []

  const findRelease = (rawTag) => {
    const decoded = decodeURIComponent(rawTag)
    return scenario.releases.find((r) => r.tag === decoded || r.tag === rawTag) ?? null
  }
  const findLatestStable = () =>
    scenario.releases.find((r) => !r.prerelease) ?? scenario.releases[0] ?? null

  const innerHttpServer = http.createServer((req, res) => {
    const host = String(req.headers.host ?? 'github.com')
      .split(':')[0]
      .toLowerCase()
    const urlObj = new URL(req.url ?? '/', `https://${host}`)
    const pathname = urlObj.pathname
    const range = req.headers.range ?? null

    const record = (status, bytesSent = 0, extra = {}) => {
      requests.push({
        ts: new Date().toISOString(),
        host,
        method: req.method ?? 'GET',
        pathname: urlObj.pathname,
        query: urlObj.search,
        path: urlObj.pathname + urlObj.search,
        range,
        status,
        bytesSent,
        ...extra
      })
    }

    if (host === 'api.github.com') {
      if (pathname === '/repos/stablyai/orca/releases') {
        const page = Number(urlObj.searchParams.get('page') ?? '1') || 1
        const perPage = Number(urlObj.searchParams.get('per_page') ?? '30') || 30
        const body = JSON.stringify(buildRestReleases(scenario.releases, page, perPage))
        record(200, Buffer.byteLength(body))
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': String(Buffer.byteLength(body))
        })
        res.end(req.method === 'HEAD' ? undefined : body)
        return
      }
      record(404, 0)
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end('{"message":"Not Found"}')
      return
    }

    if (
      host === 'objects.githubusercontent.com' ||
      host === 'release-assets.githubusercontent.com'
    ) {
      const m = /^\/e2e\/([^/]+)\/(.+)$/.exec(pathname)
      const release = m ? findRelease(m[1]) : null
      const assetName = m ? decodeURIComponent(m[2]) : ''
      const asset = release?.assets?.[assetName]
      if (!asset) {
        record(404, 0)
        res.writeHead(404)
        res.end('Not Found')
        return
      }
      const contentType = assetName.endsWith('.yml')
        ? 'text/yaml; charset=utf-8'
        : 'application/octet-stream'
      serveBufferOrFile({ req, res, asset, contentType, record })
      return
    }

    if (host === 'github.com') {
      if (pathname === '/stablyai/orca/releases.atom') {
        const xml = buildAtomXml(scenario.releases)
        record(200, Buffer.byteLength(xml))
        res.writeHead(200, {
          'Content-Type': 'application/atom+xml; charset=utf-8',
          'Content-Length': String(Buffer.byteLength(xml))
        })
        res.end(req.method === 'HEAD' ? undefined : xml)
        return
      }

      if (pathname === '/stablyai/orca/releases/latest') {
        const latest = findLatestStable()
        if (!latest) {
          record(404, 0)
          res.writeHead(404)
          res.end('No releases')
          return
        }
        const location = `https://github.com/stablyai/orca/releases/tag/${encodeURIComponent(latest.tag)}`
        record(302, 0, { location })
        res.writeHead(302, { Location: location })
        res.end()
        return
      }

      const latestDlMatch = /^\/stablyai\/orca\/releases\/latest\/download\/(.+)$/.exec(pathname)
      if (latestDlMatch) {
        const latest = findLatestStable()
        const assetName = decodeURIComponent(latestDlMatch[1])
        if (!latest?.assets?.[assetName]) {
          record(404, 0)
          res.writeHead(404)
          res.end('Not Found')
          return
        }
        const location = `https://objects.githubusercontent.com/e2e/${encodeURIComponent(latest.tag)}/${encodeURIComponent(assetName)}`
        record(302, 0, { location })
        res.writeHead(302, { Location: location })
        res.end()
        return
      }

      const dlMatch = /^\/stablyai\/orca\/releases\/download\/([^/]+)\/(.+)$/.exec(pathname)
      if (dlMatch) {
        const release = findRelease(dlMatch[1])
        const assetName = decodeURIComponent(dlMatch[2])
        if (!release?.assets?.[assetName]) {
          record(404, 0)
          res.writeHead(404)
          res.end('Not Found')
          return
        }
        const location = `https://objects.githubusercontent.com/e2e/${encodeURIComponent(release.tag)}/${encodeURIComponent(assetName)}`
        record(302, 0, { location })
        res.writeHead(302, { Location: location })
        res.end()
        return
      }

      if (pathname.startsWith('/stablyai/orca/releases/tag/')) {
        const html = '<html><body><h1>Orca E2E Release</h1></body></html>'
        record(200, Buffer.byteLength(html))
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(req.method === 'HEAD' ? undefined : html)
        return
      }
    }

    record(404, 0)
    res.writeHead(404)
    res.end('Not Found')
  })

  const proxyServer = http.createServer((_req, res) => {
    res.writeHead(405, { 'Content-Type': 'text/plain' })
    res.end('Use HTTPS CONNECT')
  })

  const activeSockets = new Set()

  proxyServer.on('connect', (req, clientSocket, head) => {
    const [rawHost] = String(req.url ?? '').split(':')
    const host = rawHost.toLowerCase()
    if (!INTERCEPTED_HOSTS.has(host)) {
      requests.push({
        ts: new Date().toISOString(),
        host,
        method: 'CONNECT',
        pathname: String(req.url ?? ''),
        query: '',
        path: String(req.url ?? ''),
        range: null,
        status: 502,
        bytesSent: 0,
        blocked: true
      })
      clientSocket.write('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n')
      clientSocket.destroy()
      return
    }

    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    const tlsSocket = new tls.TLSSocket(clientSocket, {
      isServer: true,
      key: certs.serverKey,
      cert: certs.serverCert
    })
    activeSockets.add(tlsSocket)
    tlsSocket.on('close', () => activeSockets.delete(tlsSocket))
    tlsSocket.on('error', () => {
      tlsSocket.destroy()
    })
    if (head && head.length > 0) {
      tlsSocket.unshift(head)
    }
    innerHttpServer.emit('connection', tlsSocket)
  })

  await new Promise((resolve, reject) => {
    proxyServer.once('error', reject)
    proxyServer.listen(0, '127.0.0.1', () => resolve())
  })

  const address = proxyServer.address()
  const port = typeof address === 'object' && address ? address.port : 0

  return {
    port,
    proxyUrl: `http://127.0.0.1:${port}`,
    certs,
    installedThumbprint,
    setScenario(nextScenario) {
      scenario = nextScenario
    },
    resetRequests() {
      requests = []
    },
    getRequests() {
      return [...requests]
    },
    async close() {
      for (const socket of activeSockets) {
        socket.destroy()
      }
      await new Promise((resolve) => proxyServer.close(() => resolve()))
      innerHttpServer.close()
      if (installedThumbprint) {
        removeTrustedRootCaWindows(installedThumbprint)
      }
      if (!certDir) {
        rmSync(ownCertDir, { recursive: true, force: true })
      }
    }
  }
}

async function runSelfTest() {
  const proxy = await startControlledFeedProxy({ installCa: false })
  try {
    const payload = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz')
    proxy.setScenario({
      releases: [
        {
          tag: 'v1.4.301+e2etest',
          version: '1.4.301+e2etest',
          prerelease: false,
          publishedAt: '2026-12-01T00:00:00Z',
          assets: {
            'stable.yml': { content: 'version: 1.4.301+e2etest\n' },
            'orca-windows-setup.exe': { content: payload }
          }
        }
      ]
    })

    const httpsOverProxy = (targetHost, targetPath, { method = 'GET', headers = {} } = {}) =>
      new Promise((resolve, reject) => {
        const socket = net.connect(proxy.port, '127.0.0.1', () => {
          socket.write(`CONNECT ${targetHost}:443 HTTP/1.1\r\nHost: ${targetHost}:443\r\n\r\n`)
        })
        let connectBuf = ''
        socket.on('data', function onData(chunk) {
          connectBuf += chunk.toString('utf8')
          if (!connectBuf.includes('\r\n\r\n')) {
            return
          }
          socket.off('data', onData)
          const tlsConn = tls.connect({
            socket,
            servername: targetHost,
            ca: proxy.certs.caPem
          })
          const req = https.request(
            {
              host: targetHost,
              path: targetPath,
              method,
              headers,
              createConnection: () => tlsConn
            },
            (res) => {
              const chunks = []
              res.on('data', (c) => chunks.push(c))
              res.on('end', () =>
                resolve({
                  status: res.statusCode,
                  headers: res.headers,
                  body: Buffer.concat(chunks).toString('utf8')
                })
              )
            }
          )
          req.on('error', reject)
          req.end()
        })
        socket.on('error', reject)
      })

    const atom = await httpsOverProxy('github.com', '/stablyai/orca/releases.atom')
    if (atom.status !== 200 || !atom.body.includes('v1.4.301+e2etest')) {
      throw new Error(`Atom check failed: ${atom.status}`)
    }
    const rest = await httpsOverProxy(
      'api.github.com',
      '/repos/stablyai/orca/releases?per_page=10&page=1'
    )
    if (
      rest.status !== 200 ||
      !JSON.parse(rest.body)[0]?.assets?.some((a) => a.name === 'stable.yml')
    ) {
      throw new Error(`REST check failed: ${rest.status}`)
    }
    const dlRedirect = await httpsOverProxy(
      'github.com',
      '/stablyai/orca/releases/download/v1.4.301%2Be2etest/orca-windows-setup.exe',
      { method: 'HEAD' }
    )
    if (
      dlRedirect.status !== 302 ||
      !String(dlRedirect.headers.location).includes('objects.githubusercontent.com')
    ) {
      throw new Error(`Redirect check failed: ${dlRedirect.status} ${dlRedirect.headers.location}`)
    }
    const loc = new URL(dlRedirect.headers.location)
    const rangeRes = await httpsOverProxy(loc.hostname, loc.pathname, {
      headers: { Range: 'bytes=10-19' }
    })
    if (rangeRes.status !== 206 || rangeRes.body !== 'abcdefghij') {
      throw new Error(`Range 206 check failed: ${rangeRes.status} body=${rangeRes.body}`)
    }
    const miss = await httpsOverProxy(
      'github.com',
      '/stablyai/orca/releases/download/v1.4.301%2Be2etest/latest.yml',
      { method: 'HEAD' }
    )
    if (miss.status !== 404) {
      throw new Error(`404 check failed: ${miss.status}`)
    }

    // Real electron-updater Provider-to-proxy blockmap URL routing check (Test 4d fixture shape):
    // installed old keeps suffix (1.4.900+e2etest), new manifest uses core version (1.4.901).
    const reqFromRepo = createRequire(path.resolve(import.meta.dirname, '../../../package.json'))
    const { Provider } = reqFromRepo('electron-updater/out/providers/Provider.js')
    const baseInstallerUrl = new URL(
      'https://github.com/stablyai/orca/releases/download/v1.4.901/orca-windows-setup.exe'
    )
    const [oldBmUrl, newBmUrl] = Provider.prototype.getBlockMapFiles.call(
      {},
      baseInstallerUrl,
      '1.4.900+e2etest',
      '1.4.901'
    )
    if (oldBmUrl.href === newBmUrl.href) {
      throw new Error(`Provider.getBlockMapFiles collapsed URLs: ${oldBmUrl.href}`)
    }
    if (
      decodeURIComponent(oldBmUrl.pathname) !==
        '/stablyai/orca/releases/download/v1.4.900+e2etest/orca-windows-setup.exe.blockmap' ||
      decodeURIComponent(newBmUrl.pathname) !==
        '/stablyai/orca/releases/download/v1.4.901/orca-windows-setup.exe.blockmap'
    ) {
      throw new Error(
        `Unexpected Provider.getBlockMapFiles paths: old=${oldBmUrl.pathname} new=${newBmUrl.pathname}`
      )
    }
    proxy.setScenario({
      releases: [
        {
          tag: 'v1.4.901',
          version: '1.4.901',
          prerelease: false,
          publishedAt: '2026-12-02T00:00:00Z',
          assets: {
            'orca-windows-setup.exe.blockmap': { content: Buffer.from('NEW_BM_1.4.901') }
          }
        },
        {
          tag: 'v1.4.900+e2etest',
          version: '1.4.900+e2etest',
          prerelease: false,
          publishedAt: '2026-12-01T00:00:00Z',
          assets: {
            'orca-windows-setup.exe.blockmap': { content: Buffer.from('OLD_BM_1.4.900+e2etest') }
          }
        }
      ]
    })
    const fetchFollowingRedirect = async (u) => {
      const r1 = await httpsOverProxy(u.hostname, u.pathname + u.search)
      if (r1.status !== 302 || !r1.headers.location) {
        throw new Error(`Expected 302 for ${u.href}, got ${r1.status}`)
      }
      const next = new URL(r1.headers.location)
      return httpsOverProxy(next.hostname, next.pathname + next.search)
    }
    const oldBmRes = await fetchFollowingRedirect(oldBmUrl)
    const newBmRes = await fetchFollowingRedirect(newBmUrl)
    if (oldBmRes.status !== 200 || oldBmRes.body !== 'OLD_BM_1.4.900+e2etest') {
      throw new Error(
        `Old blockmap provider-to-proxy check failed: ${oldBmRes.status} ${oldBmRes.body}`
      )
    }
    if (newBmRes.status !== 200 || newBmRes.body !== 'NEW_BM_1.4.901') {
      throw new Error(
        `New blockmap provider-to-proxy check failed: ${newBmRes.status} ${newBmRes.body}`
      )
    }
    const { runPowerShellVerifierProbe } = await import('./ps-probe.mjs')
    runPowerShellVerifierProbe(proxy.proxyUrl)
    console.log(
      `cert-and-proxy selftest + Provider.getBlockMapFiles URL check PASSED (${proxy.getRequests().length} requests recorded)`
    )
  } finally {
    await proxy.close()
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  if (process.argv.includes('--selftest')) {
    await runSelfTest()
  }
}
