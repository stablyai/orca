import { existsSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import transcribeCppPackages from './transcribe-cpp-packages.json'

/** Desktop and orca serve share the app’s speech engine packages; orcad slots omit them. */

/** Set by `orca serve` for orcad: the app's node_modules directory holding the speech engine packages. */
export const SPEECH_RECOGNIZER_DIR_ENV = 'ORCA_SPEECH_RECOGNIZER_DIR'

// Packaging reads the same table. Intel Macs run transcribe-cpp on the CPU (its x64 build has no GPU backend).
const TRANSCRIBE_CPP_PACKAGES: Record<string, string> = transcribeCppPackages

/** The files that show `nodeModulesDir` holds transcribe-cpp and this host's native package for it. */
function speechEnginePackageMarkers(
  nodeModulesDir: string,
  platform: string,
  arch: string
): string[] | null {
  const native = TRANSCRIBE_CPP_PACKAGES[`${platform}-${arch}`]
  return native === undefined
    ? null
    : [
        join(nodeModulesDir, 'transcribe-cpp', 'package.json'),
        join(nodeModulesDir, ...native.split('/'), 'contract.json')
      ]
}

/** Whether `nodeModulesDir` holds transcribe-cpp and this host's native package for it. */
export function hasSpeechEnginePackage(
  nodeModulesDir: string,
  platform: string = process.platform,
  arch: string = process.arch
): boolean {
  const markers = speechEnginePackageMarkers(nodeModulesDir, platform, arch)
  return markers !== null && markers.every((marker) => existsSync(marker))
}

/** hasSpeechEnginePackage without blocking the thread, for lookups made on a user action. */
export async function hasSpeechEnginePackageAsync(
  nodeModulesDir: string,
  platform: string = process.platform,
  arch: string = process.arch
): Promise<boolean> {
  const markers = speechEnginePackageMarkers(nodeModulesDir, platform, arch)
  if (!markers) {
    return false
  }
  const found = await Promise.all(
    markers.map((marker) =>
      access(marker).then(
        () => true,
        () => false
      )
    )
  )
  return found.every(Boolean)
}
