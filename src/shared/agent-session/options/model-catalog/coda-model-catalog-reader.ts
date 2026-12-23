import { homedir } from 'node:os'
import { join } from 'node:path'
import { readdir, readFile, stat } from 'node:fs/promises'
import type { CommitMessageModel } from '../../../source-control/ai/generation/commit-message-agent-spec'
import { parseCodaCatalogModels } from './coda-model-catalog-parse'

/**
 * Coda has no `models` subcommand; its model catalog lives on disk at
 * `~/.coda/catalog/<hash>.json`, refreshed by the CLI's own setup/providers flow.
 * The reader picks the freshest catalog file and parses it into picker rows.
 * The parse half lives in coda-model-catalog-parse.ts (no node:fs imports) so
 * renderer bundles importing the coda option catalog never pull node:fs in.
 */

export { CODA_DEFAULT_MODEL_ID, parseCodaCatalogModels } from './coda-model-catalog-parse'

/** The coda home this host reads, honoring CODA_HOME like coda's own hook settings. */
export function getCodaHome(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.CODA_HOME?.trim()
  return explicit || join(homedir(), '.coda')
}

/** Read the freshest catalog file under the given coda home; null when none yields models. */
export async function readCodaModelCatalog(
  codaHome?: string
): Promise<CommitMessageModel[] | null> {
  const home = codaHome ?? getCodaHome()
  const catalogDir = join(home, 'catalog')
  let catalogPaths: string[]
  try {
    const names = (await readdir(catalogDir)).filter((name) => name.endsWith('.json'))
    const withTimes = await Promise.all(
      names.map(async (name) => {
        const fullPath = join(catalogDir, name)
        const info = await stat(fullPath).catch(() => null)
        return { path: fullPath, mtimeMs: info?.mtimeMs ?? 0 }
      })
    )
    catalogPaths = withTimes.sort((a, b) => b.mtimeMs - a.mtimeMs).map((entry) => entry.path)
  } catch {
    return null
  }
  for (const catalogPath of catalogPaths) {
    try {
      const content = await readFile(catalogPath, 'utf8')
      const models = parseCodaCatalogModels(content)
      if (models.length > 0) {
        return models
      }
    } catch {
      // Try the next catalog file.
    }
  }
  return null
}
