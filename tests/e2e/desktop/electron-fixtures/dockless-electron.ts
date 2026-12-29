import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import { copyPrivateTree } from '../../../../config/scripts/artifact-storage/reflink-copy/space-sharing-copy.mjs'

const PLIST = path.join('Electron.app', 'Contents', 'Info.plist')

/** The Electron for hidden runs on a developer's Mac: a copy that never gets a Dock icon. Null means use the stock app. */
export function docklessElectronDist(repoRoot: string): string | null {
  if (
    process.platform !== 'darwin' ||
    process.env.CI ||
    process.env.ORCA_E2E_FOREGROUND === '1' ||
    process.env.ORCA_E2E_FORCE_HEADFUL === '1'
  ) {
    return null
  }
  if (process.env.ELECTRON_OVERRIDE_DIST_PATH) {
    return process.env.ELECTRON_OVERRIDE_DIST_PATH
  }
  try {
    return prepareDocklessElectron(repoRoot)
  } catch (error) {
    const reason = error instanceof Error ? error.message.split('\n')[0] : String(error)
    console.warn(`[e2e] Using stock Electron, so the Dock will show test launches: ${reason}`)
    return null
  }
}

function prepareDocklessElectron(repoRoot: string): string {
  const stock = path.join(repoRoot, 'node_modules', 'electron', 'dist')
  const cacheDir = path.join(repoRoot, '.cache', 'e2e-electron')
  // One folder per version, so an Electron update never moves a copy another worker is running.
  const dockless = path.join(cacheDir, readFileSync(path.join(stock, 'version'), 'utf8').trim())
  if (existsSync(dockless)) {
    return dockless
  }

  mkdirSync(cacheDir, { recursive: true })
  const staging = mkdtempSync(path.join(cacheDir, 'staging-'))
  try {
    const copy = path.join(staging, 'dist')
    copyPrivateTree(stock, copy)
    // macOS reads this before any JavaScript runs, so app.dock.hide() is too late to stop the icon.
    execFileSync('/usr/bin/plutil', [
      '-replace',
      'LSUIElement',
      '-bool',
      'YES',
      path.join(copy, PLIST)
    ])
    renameSync(copy, dockless)
  } catch (error) {
    // Rename never replaces a finished copy, so a second worker keeps the one the first may be running.
    if (!existsSync(dockless)) {
      throw error
    }
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  return dockless
}
