import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { quotePosixShell } from '../../../src/shared/shell/launch/shell-argument-quoting'
import { test as base } from '../desktop/electron-fixtures/orca-app'

export type UsageFixture = {
  root: string
  bin: string
  command: string
  backendUrl: string
  failWeb: (status: number) => void
  failRpc: () => void
  enableBackend: () => void
}

export const test = base.extend<{ codexUsage: UsageFixture }>({
  codexUsage: async ({ orcaAppExtraEnv }, provideFixture) => {
    if (Object.keys(orcaAppExtraEnv).some((key) => key.toLowerCase() === 'path')) {
      throw new Error('The Codex usage fixture must own PATH to avoid launching a real CLI')
    }
    const root = mkdtempSync(path.join(tmpdir(), 'orca-usage-command-'))
    const server = createServer((_request, response) => {
      response.setHeader('Content-Type', 'application/json')
      response.statusCode = backendEnabled ? 200 : failureCode
      response.end(
        JSON.stringify(
          _request.url?.includes('reset-credits')
            ? { available_count: 0 }
            : {
                plan_type: 'plus',
                rate_limit: { primary_window: { used_percent: 61, limit_window_seconds: 18000 } }
              }
        )
      )
    })
    let backendEnabled = false
    let failureCode = 503
    try {
      const bin = path.join(root, 'bin')
      const script = path.join(root, 'usage-fixture.cjs')
      const rpcError = path.join(root, 'rpc-error.txt')
      const runtimeDir = path.join(root, 'runtime with spaces')
      mkdirSync(bin)
      symlinkSync(
        path.dirname(process.execPath),
        runtimeDir,
        process.platform === 'win32' ? 'junction' : 'dir'
      )
      const configuredProgram = path.join(runtimeDir, path.basename(process.execPath))
      writeFileSync(
        script,
        `
const readline = require('node:readline')
const fs = require('node:fs')
if (process.argv.includes('--version')) { console.log('codex-cli 0.177.4'); process.exit(0) }
const percent = process.argv.includes('--configured') ? 37 : 7
readline.createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line)
  if (request.id === undefined) return
  const result = request.method === 'initialize' ? {} : {
    rateLimits: { planType: 'plus', primary: { usedPercent: percent, windowDurationMins: 300 } },
    rateLimitResetCredits: { availableCount: 0 }
  }
  const error = request.method !== 'initialize' && fs.existsSync(${JSON.stringify(rpcError)})
    ? { code: -32603, message: fs.readFileSync(${JSON.stringify(rpcError)}, 'utf8') } : null
  console.log(JSON.stringify(error ? { id: request.id, error } : { id: request.id, result }))
})
`
      )
      const defaultCommand = path.join(bin, process.platform === 'win32' ? 'codex.cmd' : 'codex')
      writeFileSync(
        defaultCommand,
        process.platform === 'win32'
          ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
          : `#!/bin/sh\nexec ${quotePosixShell(process.execPath)} ${quotePosixShell(script)} "$@"\n`
      )
      chmodSync(defaultCommand, 0o755)
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => {
          server.off('error', reject)
          resolve()
        })
      })
      const address = server.address()
      if (!address || typeof address === 'string') {
        throw new Error('Fixture server has no TCP address')
      }
      await provideFixture({
        root,
        bin,
        command: `${JSON.stringify(configuredProgram)} ${JSON.stringify(script)} --configured`,
        backendUrl: `http://127.0.0.1:${address.port}`,
        failWeb: (status) => {
          backendEnabled = false
          failureCode = status
        },
        failRpc: () => writeFileSync(rpcError, 'temporary RPC outage from repaired command'),
        enableBackend: () => {
          backendEnabled = true
        }
      })
    } finally {
      try {
        server.closeAllConnections()
        if (server.listening) {
          await new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve()))
          )
        }
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  },
  launchEnv: async ({ codexUsage }, provideFixture) => {
    await provideFixture({
      PATH: `${codexUsage.bin}${path.delimiter}${process.env.PATH ?? ''}`,
      HTTP_PROXY: 'http://127.0.0.1:9',
      HTTPS_PROXY: 'http://127.0.0.1:9',
      ALL_PROXY: 'http://127.0.0.1:9',
      NO_PROXY: '127.0.0.1'
    })
  }
})
