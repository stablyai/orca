// An independently owned, isolated `orca serve` host for Hotel E2E: its own profile and process,
// started and stopped by the test, so the Hotel can be watched while a paired host goes away.
// Launched the way the replaced-terminal spec launches its server (headless Electron serve).
import path from 'node:path'
import { createServer } from 'node:net'
import { _electron as electron } from '@stablyai/playwright-test'
import { getOrcaElectronLaunchArgs } from '../../desktop/electron-fixtures/electron-launch-args'
import { stopServeElectronAppForE2E } from '../../desktop/electron-fixtures/electron-process-shutdown'

export type HotelServeHost = { pairingUrl: string; stop: () => Promise<void> }

/** A free loopback port, so a restarted host can listen where its paired client expects it. */
export async function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

export async function startHotelServeHost(
  env: NodeJS.ProcessEnv,
  port = 0
): Promise<HotelServeHost> {
  const mainPath = path.join(process.cwd(), 'out', 'main', 'index.js')
  const app = await electron.launch({
    args: [
      ...getOrcaElectronLaunchArgs(mainPath, false),
      '--serve',
      '--serve-json',
      '--serve-port',
      String(port),
      '--serve-pairing-address',
      '127.0.0.1'
    ],
    env: Object.fromEntries(
      Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)
    )
  })
  let stopped = false
  const stop = async (): Promise<void> => {
    if (!stopped) {
      stopped = true
      await stopServeElectronAppForE2E(app)
    }
  }
  try {
    const stdout = app.process().stdout
    if (!stdout) {
      throw new Error('orca serve has no stdout')
    }
    let text = ''
    const pairingUrl = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`orca serve not ready: ${text}`)), 120_000)
      stdout.on('data', (chunk: Buffer) => {
        text += chunk.toString('utf8')
        const match = /"url"\s*:\s*"(orca:\/\/[^"]+)"/.exec(text)
        if (match) {
          clearTimeout(timer)
          resolve(match[1])
        }
      })
    })
    return { pairingUrl, stop }
  } catch (error) {
    await stop().catch(() => undefined)
    throw error
  }
}
