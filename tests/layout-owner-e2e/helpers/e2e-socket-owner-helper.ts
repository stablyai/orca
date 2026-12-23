import { execFileSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'

export const E2E_SOCKET_OWNER_HELPER_ENV = 'ORCA_E2E_SOCKET_OWNER_HELPER'

/**
 * macOS apps look for `orca-socket-owner` beside their executable, but e2e launches the shared npm
 * Electron binary, so paired desktops could not host client pages (their SOCKS listener refuses
 * without it). Build it into out/ and point the app at it. Linux reads /proc and needs nothing.
 */
export function prepareE2ESocketOwnerHelper(root: string): void {
  if (process.platform !== 'darwin') {
    return
  }
  const source = path.join(root, 'native', 'socket-owner-macos', 'main.swift')
  const output = path.join(root, 'out', 'e2e-native', 'orca-socket-owner')
  if (!existsSync(output) || statSync(output).mtimeMs < statSync(source).mtimeMs) {
    try {
      execFileSync(
        process.execPath,
        [
          path.join(
            root,
            'config',
            'scripts',
            'native-build',
            'macos',
            'build-socket-owner-macos.mjs'
          ),
          '--single-arch',
          '--output',
          output
        ],
        { cwd: root, stdio: 'inherit', timeout: 120_000 }
      )
    } catch (error) {
      console.warn(
        `[e2e] orca-socket-owner build failed; client-hosted browser specs will fail: ${String(error)}`
      )
      return
    }
  }
  process.env[E2E_SOCKET_OWNER_HELPER_ENV] = output
}
