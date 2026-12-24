import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  ORCAD_CLI_MAIN_FILENAME,
  ORCAD_CLI_PACKAGE_FILENAME
} from '../orcad-distribution/orcad-artifacts'

// A supervisor may boot older single-file slots whose package has no sibling digest.
export async function hasCompleteNodeCli(dir: string): Promise<boolean> {
  try {
    const pkg: unknown = JSON.parse(await readFile(join(dir, ORCAD_CLI_PACKAGE_FILENAME), 'utf8'))
    if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
      return false
    }
    if (!('cliMainSha256' in pkg)) {
      return true
    }
    const main = await readFile(join(dir, ORCAD_CLI_MAIN_FILENAME))
    return createHash('sha256').update(main).digest('hex') === pkg.cliMainSha256
  } catch {
    return false
  }
}
