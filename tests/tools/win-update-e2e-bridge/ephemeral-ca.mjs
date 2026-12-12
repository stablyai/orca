// Ephemeral Root CA, TLS leaf cert, and wrong-publisher code-signing cert generator
// + Windows LocalMachine\Root trust helpers for isolated GitHub-hosted Windows E2E runners.

import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** Parse an X.509 Distinguished Name string (RFC 2253 / PowerShell Subject) into exact RDN map. */
export function parseSubjectCn(subject) {
  if (typeof subject !== 'string' || !subject.trim()) {
    return null
  }
  const seq = subject.trim()
  let quoted = false
  let key = null
  let token = ''
  const result = new Map()
  for (let i = 0; i <= seq.length; i++) {
    if (i === seq.length) {
      if (key !== null) {
        result.set(key.trim(), token.trim())
      }
      break
    }
    const ch = seq[i]
    if (quoted) {
      if (ch === '"') {
        quoted = false
        continue
      }
    } else {
      if (ch === '"') {
        quoted = true
        continue
      }
      if (ch === '\\' && i + 1 < seq.length) {
        i++
        token += seq[i]
        continue
      }
      if (key === null && ch === '=') {
        key = token
        token = ''
        continue
      }
      if (ch === ',' || ch === ';' || ch === '+') {
        if (key !== null) {
          result.set(key.trim(), token.trim())
        }
        key = null
        token = ''
        continue
      }
    }
    token += ch
  }
  return result.get('CN') ?? null
}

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

function resolveSignToolPath() {
  const ps = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$st = Get-ChildItem -Path 'C:\\Program Files (x86)\\Windows Kits\\10\\bin\\*\\x64\\signtool.exe' | Sort-Object FullName -Descending | Select-Object -First 1",
    "if (-not $st) { $st = Get-ChildItem -Path 'C:\\Program Files (x86)\\Windows Kits\\10\\bin\\*\\arm64\\signtool.exe' | Sort-Object FullName -Descending | Select-Object -First 1 }",
    'if ($st) { Write-Output $st.FullName }'
  ].join('; ')
  const found = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8',
    env: { ...process.env, PSModulePath: '' }
  }).trim()
  if (!found || !existsSync(found)) {
    throw new Error('Could not locate Windows SDK signtool.exe for wrong-publisher control signing')
  }
  return found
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
    certDir,
    caKeyPath: caKey,
    caCrtPath: caCrt,
    caPem: readFileSync(caCrt, 'utf8'),
    serverKey: readFileSync(srvKey, 'utf8'),
    serverCert: readFileSync(srvCrt, 'utf8')
  }
}

/**
 * Create a valid-chain Authenticode-signed copy of an installer with a non-matching CN,
 * chained to the ephemeral test Root CA already trusted in Cert:\LocalMachine\Root.
 * Used to prove bridge and Azure clients actively enforce publisherName CN verification.
 */
export function signWithWrongPublisherCert({
  srcExe,
  destExe,
  certs,
  subjectCn = 'Wrong Publisher E2E Test'
}) {
  const openssl = resolveOpenSslPath()
  const signtool = resolveSignToolPath()
  const dir = certs.certDir
  const keyPath = path.join(dir, 'wrong-pub.key')
  const csrPath = path.join(dir, 'wrong-pub.csr')
  const crtPath = path.join(dir, 'wrong-pub.crt')
  const extPath = path.join(dir, 'wrong-pub.ext')
  const pfxPath = path.join(dir, 'wrong-pub.pfx')
  const pfxPass = 'orca-e2e-wrong-pub'

  if (!existsSync(pfxPath)) {
    writeFileSync(
      extPath,
      [
        'basicConstraints = CA:FALSE',
        'keyUsage = critical, digitalSignature',
        'extendedKeyUsage = codeSigning'
      ].join('\n')
    )
    const runOpenSsl = (args) =>
      execFileSync(openssl, args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] })
    runOpenSsl([
      'req',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      csrPath,
      '-subj',
      `/CN=${subjectCn}`
    ])
    runOpenSsl([
      'x509',
      '-req',
      '-in',
      csrPath,
      '-CA',
      certs.caCrtPath,
      '-CAkey',
      certs.caKeyPath,
      '-CAcreateserial',
      '-out',
      crtPath,
      '-days',
      '2',
      '-sha256',
      '-extfile',
      extPath
    ])
    runOpenSsl([
      'pkcs12',
      '-export',
      '-out',
      pfxPath,
      '-inkey',
      keyPath,
      '-in',
      crtPath,
      '-certfile',
      certs.caCrtPath,
      '-passout',
      `pass:${pfxPass}`
    ])
  }

  mkdirSync(path.dirname(destExe), { recursive: true })
  copyFileSync(srcExe, destExe)
  // Strip any existing Azure/SignPath signature first so signtool writes a clean single wrong-publisher signature.
  try {
    execFileSync(signtool, ['remove', '/s', destExe], { stdio: 'ignore' })
  } catch {
    // Already unsigned.
  }
  execFileSync(signtool, ['sign', '/f', pfxPath, '/p', pfxPass, '/fd', 'SHA256', destExe], {
    stdio: 'pipe'
  })

  const verifyRaw = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $s = Get-AuthenticodeSignature -LiteralPath $env:CHK_EXE; [PSCustomObject]@{ Status = [string]$s.Status; Subject = if ($s.SignerCertificate) { $s.SignerCertificate.Subject } else { $null } } | ConvertTo-Json -Compress'
    ],
    { encoding: 'utf8', env: { ...process.env, PSModulePath: '', CHK_EXE: destExe } }
  ).trim()
  const verified = JSON.parse(verifyRaw)
  const actualCn = parseSubjectCn(verified.Subject)
  if (verified.Status !== 'Valid' || actualCn !== subjectCn) {
    throw new Error(
      `Wrong-publisher control installer failed exact CN verification: Status=${verified.Status}, CN='${actualCn}' (expected '${subjectCn}')`
    )
  }
  return { ...verified, cn: actualCn }
}

export function installTrustedRootCaWindows(caCrtPath) {
  const ps = [
    "$ErrorActionPreference = 'Stop'",
    '$cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($env:CA_CRT_PATH)',
    "$store = New-Object System.Security.Cryptography.X509Certificates.X509Store('Root', 'LocalMachine')",
    "$store.Open('ReadWrite')",
    'try { $store.Add($cert) } finally { $store.Close() }',
    'Write-Output $cert.Thumbprint'
  ].join('\n')
  const thumbprint = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', ps],
    { encoding: 'utf8', env: { ...process.env, PSModulePath: '', CA_CRT_PATH: caCrtPath } }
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
  const ps = [
    "$store = New-Object System.Security.Cryptography.X509Certificates.X509Store('Root', 'LocalMachine')",
    "$store.Open('ReadWrite')",
    'try {',
    '  $found = $store.Certificates.Find([System.Security.Cryptography.X509Certificates.X509FindType]::FindByThumbprint, $env:CA_THUMBPRINT, $false)',
    '  foreach ($c in $found) { $store.Remove($c) }',
    '} finally { $store.Close() }'
  ].join('\n')
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      stdio: 'ignore',
      env: { ...process.env, PSModulePath: '', CA_THUMBPRINT: thumbprint }
    })
  } catch {
    // Best-effort cleanup on disposable VM teardown.
  }
}
