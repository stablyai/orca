// Ephemeral Root CA and TLS leaf cert generator + Windows LocalMachine\Root trust helpers
// for isolated GitHub-hosted Windows E2E test runners.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

function resolveOpenSslPath() {
  const candidates = [
    'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
    'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe',
    'C:\\Program Files (x86)\\Git\\usr\\bin\\openssl.exe'
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate
    }
  }
  return 'openssl'
}

export function generateEphemeralCerts(certDir) {
  mkdirSync(certDir, { recursive: true })
  const openssl = resolveOpenSslPath()
  const caKey = path.join(certDir, 'ca.key')
  const caCrt = path.join(certDir, 'ca.crt')
  const caExt = path.join(certDir, 'ca.cnf')
  const srvKey = path.join(certDir, 'server.key')
  const srvCsr = path.join(certDir, 'server.csr')
  const srvCrt = path.join(certDir, 'server.crt')
  const srvExt = path.join(certDir, 'server.ext')

  writeFileSync(
    caExt,
    [
      '[req]',
      'distinguished_name = dn',
      'x509_extensions = v3_ca',
      'prompt = no',
      '[dn]',
      'CN = Orca Win Update E2E Test CA',
      '[v3_ca]',
      'basicConstraints = critical, CA:TRUE, pathlen:0',
      'keyUsage = critical, keyCertSign, cRLSign',
      'subjectKeyIdentifier = hash'
    ].join('\n')
  )

  writeFileSync(
    srvExt,
    [
      'basicConstraints = CA:FALSE',
      'keyUsage = critical, digitalSignature, keyEncipherment',
      'extendedKeyUsage = serverAuth',
      'subjectAltName = DNS:github.com, DNS:api.github.com, DNS:objects.githubusercontent.com, DNS:release-assets.githubusercontent.com, DNS:localhost, IP:127.0.0.1'
    ].join('\n')
  )

  const runOpenSsl = (args) =>
    execFileSync(openssl, args, { cwd: certDir, stdio: ['ignore', 'pipe', 'pipe'] })

  runOpenSsl([
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '2',
    '-keyout',
    caKey,
    '-out',
    caCrt,
    '-config',
    caExt
  ])

  runOpenSsl([
    'req',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    srvKey,
    '-out',
    srvCsr,
    '-subj',
    '/CN=github.com'
  ])

  runOpenSsl([
    'x509',
    '-req',
    '-in',
    srvCsr,
    '-CA',
    caCrt,
    '-CAkey',
    caKey,
    '-CAcreateserial',
    '-out',
    srvCrt,
    '-days',
    '2',
    '-sha256',
    '-extfile',
    srvExt
  ])

  return {
    caCrtPath: caCrt,
    caPem: readFileSync(caCrt, 'utf8'),
    serverKey: readFileSync(srvKey, 'utf8'),
    serverCert: readFileSync(srvCrt, 'utf8')
  }
}

export function installTrustedRootCaWindows(caCrtPath) {
  const ps = [
    "$ErrorActionPreference = 'Stop'",
    `$cert = Import-Certificate -FilePath '${caCrtPath.replace(/'/g, "''")}' -CertStoreLocation Cert:\\LocalMachine\\Root`,
    'Write-Output $cert.Thumbprint'
  ].join('; ')
  const thumbprint = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', ps],
    { encoding: 'utf8' }
  ).trim()
  if (!/^[0-9A-Fa-f]{40}$/.test(thumbprint)) {
    throw new Error(`Unexpected root CA thumbprint after import: ${thumbprint}`)
  }
  return thumbprint
}

export function removeTrustedRootCaWindows(thumbprint) {
  if (!thumbprint || !/^[0-9A-Fa-f]{40}$/.test(thumbprint)) {
    return
  }
  const ps = `Get-Item -LiteralPath 'Cert:\\LocalMachine\\Root\\${thumbprint}' -ErrorAction SilentlyContinue | Remove-Item -Force`
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      stdio: 'ignore'
    })
  } catch {
    // Best-effort cleanup on disposable VM teardown.
  }
}
