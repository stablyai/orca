import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isWebClientFilePath } from '../remote-runtime/orcad-distribution/orcad-web-client-artifacts'

export const WEB_CLIENT_FILES_FILENAME = '.orca-web-client-files.json'

/** Limits HTTP access when desktop and browser assets share one installed directory. */
export function readBundledWebClientFiles(root: string): ReadonlySet<string> | undefined {
  const manifestPath = join(root, WEB_CLIENT_FILES_FILENAME)
  if (!existsSync(manifestPath)) {
    return undefined
  }
  const files: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (
    !Array.isArray(files) ||
    !files.every(isWebClientFilePath) ||
    !files.includes('web-index.html')
  ) {
    throw new Error('Invalid bundled web client file manifest')
  }
  return new Set(files)
}
