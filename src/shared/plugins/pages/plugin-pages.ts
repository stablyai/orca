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

/** What only a page may set. `workspaceList: "keep"` leaves the workspace list as the person has it,
 *  instead of hiding it while the page is open. */
const pluginPageLayoutSchema = lazyZodSchema(() =>
  z.looseObject({ workspaceList: z.enum(['hide', 'keep']).optional() })
)
type PluginPageLayout = { workspaceList?: 'hide' | 'keep' }

type PluginPageContribution = PluginPanelContribution & PluginPageLayout & { page: true }

export function isPluginPage(panel: object): panel is PluginPageContribution {
  return 'page' in panel && panel.page === true
}

/** What the plugin list says about a page; nothing for a sidebar panel. */
export function projectPluginPage(panel: object): { page?: true; keepsWorkspaceList?: true } {
  if (!isPluginPage(panel)) {
    return {}
  }
  return { page: true, ...(panel.workspaceList === 'keep' ? { keepsWorkspaceList: true } : {}) }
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
  const accepted: PluginPanelContribution[] = []
  const pages: PluginPageContribution[] = []
  const { contributes } = manifest
  for (const [index, declared] of file.data.pages.entries()) {
    const layout = pluginPageLayoutSchema.safeParse(declared)
    if (!layout.success) {
      const reason = layout.error.issues.map((issue) => issue.message).join('; ')
      warnings.push(`${PLUGIN_PAGES_FILENAME}: page ${index + 1} is left out: ${reason}`)
      continue
    }
    const { workspaceList, ...page } = layout.data
    // The manifest's own parser, so a page meets every rule a panel does, unique ids included.
    const panels = [...contributes.panels, ...accepted, page]
    const parsed = parseHostPluginManifest({ ...manifest, contributes: { ...contributes, panels } })
    const panel = parsed.ok ? parsed.manifest.contributes.panels.at(-1) : undefined
    const problem = !parsed.ok
      ? parsed.error.replaceAll(`contributes.panels[${panels.length - 1}]`, `pages[${index}]`)
      : panel
        ? await entryProblem(panel.entry)
        : 'not a page'
    if (parsed.ok && panel && problem === null) {
      accepted.push(panel)
      pages.push({ ...panel, ...(workspaceList ? { workspaceList } : {}), page: true })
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
        panels: [...contributes.panels, ...pages]
      }
    },
    warnings
  }
}
