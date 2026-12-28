import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import { copyPrivateTree } from '../../../../config/scripts/artifact-storage/reflink-copy/space-sharing-copy.mjs'

const PLIST = path.join('Electron.app', 'Contents', 'Info.plist')

function electronVersionIn(dist: string): string | null {
  const versionFile = path.join(dist, 'version')
  return existsSync(versionFile) ? readFileSync(versionFile, 'utf8').trim() : null
}

/** A private Electron copy that never gets a Dock icon, or null where the stock app is right: CI, other OSes and visible runs. */
export function docklessElectronDist(repoRoot: string): string | null {
  if (
    process.platform !== 'darwin' ||
    process.env.CI ||
    process.env.ORCA_E2E_FOREGROUND === '1' ||
    process.env.ORCA_E2E_FORCE_HEADFUL === '1'
  ) {
    return null
  }
  const stock = path.join(repoRoot, 'node_modules', 'electron', 'dist')
  const cacheDir = path.join(repoRoot, '.cache', 'e2e-electron')
  const dockless = path.join(cacheDir, 'dist')
  const version = electronVersionIn(stock)
  const cachedVersion = electronVersionIn(dockless)
  if (cachedVersion === version) {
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
    if (cachedVersion) {
      renameSync(dockless, path.join(staging, 'outdated'))
    }
    renameSync(copy, dockless)
  } catch (error) {
    // Rename never replaces a finished copy, so a second worker keeps the one the first may be running.
    if (electronVersionIn(dockless) !== version) {
      throw error
    }
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  return dockless
}
