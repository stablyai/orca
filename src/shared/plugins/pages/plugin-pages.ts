import { errorMessage } from '../../errors/error-message'
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { PluginPanelContribution } from '../contributions/plugin-panel-contribution'
import { parseHostPluginManifest, type PluginManifest } from '../manifest/plugin-manifest'

/**
 * A plugin's full pages, opened from the app rail. Each is declared like a panel, but in its own
 * file beside the manifest: an Orca without pages refuses a manifest with a key it does not know,
 * and ignores a file it does not know. Merged into the manifest's panels, a page gets a panel's
 * frame, permissions and API, and nothing else.
 */
export const PLUGIN_PAGES_FILENAME = 'orca-pages.json'
export const PLUGIN_PAGES_MAX_BYTES = 64 * 1024
export const PLUGIN_PAGE_LIMIT = 8

const pluginPagesFileSchema = lazyZodSchema(() =>
  z.strictObject({
    $schema: z.string().max(2048).optional(),
    pages: z.array(z.unknown()).max(PLUGIN_PAGE_LIMIT)
  })
)

type PluginPageContribution = PluginPanelContribution & { page: true }

export function isPluginPage(panel: object): panel is PluginPageContribution {
  return 'page' in panel && panel.page === true
}

/** Adds the pages the file declares. One that breaks a panel rule, or whose entry has a problem, is
 *  left out with its reason and takes no id. */
export async function mergePluginPages<Manifest extends PluginManifest>(
  manifest: Manifest,
  text: string,
  entryProblem: (entry: string) => Promise<string | null>
): Promise<{ manifest: Manifest; warnings: string[] }> {
  const refuse = (reason: string) => ({
    manifest,
    warnings: [`${PLUGIN_PAGES_FILENAME} isn't used: ${reason}`]
  })
  // Approval of a format 1 plugin with no panel or worker does not cover its files, so a page
  // could add or change code unasked. Format 2 declares a profile, and approval follows that.
  if (manifest.manifestVersion !== 2) {
    return refuse('pages need manifest format 2')
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    return refuse(`invalid JSON: ${errorMessage(error)}`)
  }
  const file = pluginPagesFileSchema.safeParse(raw)
  if (!file.success) {
    return refuse(file.error.issues.map((issue) => issue.message).join('; '))
  }
  const warnings: string[] = []
  const pages: PluginPanelContribution[] = []
  const { contributes } = manifest
  for (const [index, page] of file.data.pages.entries()) {
    // The manifest's own parser, so a page meets every rule a panel does, unique ids included.
    const panels = [...contributes.panels, ...pages, page]
    const parsed = parseHostPluginManifest({ ...manifest, contributes: { ...contributes, panels } })
    const accepted = parsed.ok ? parsed.manifest.contributes.panels.at(-1) : undefined
    const problem = !parsed.ok
      ? parsed.error.replaceAll(`contributes.panels[${panels.length - 1}]`, `pages[${index}]`)
      : accepted
        ? await entryProblem(accepted.entry)
        : 'not a page'
    if (parsed.ok && accepted && problem === null) {
      pages.push(accepted)
      warnings.push(...(parsed.warnings ?? []))
    } else {
      warnings.push(`${PLUGIN_PAGES_FILENAME}: page ${index + 1} is left out: ${problem}`)
    }
  }
  return {
    manifest: {
      ...manifest,
      contributes: {
        ...contributes,
        panels: [...contributes.panels, ...pages.map((page) => ({ ...page, page: true as const }))]
      }
    },
    warnings
  }
}
