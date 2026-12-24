// The built-in NVIDIA OpenShell environment: a synthetic recipe that every repo lists while the
// setting is on, whose lifecycle runs in Orca's OpenShell driver instead of recipe scripts.
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { OrcaVmRecipe } from '../../workspace-setup/orca-yaml-hook-types'

export const OPENSHELL_RECIPE_ID = 'orca-builtin-openshell'
/** Never executed: the driver resolver routes this recipe away from the shell runner. */
export const OPENSHELL_RECIPE_COMMAND = 'orca-builtin:openshell'

/** Official image that already has Node.js, npm and git and declares no root user, so OpenShell
 *  runs it as uid 1000; used when the image setting is empty. */
export const DEFAULT_OPENSHELL_IMAGE = 'docker.io/library/node:22-bookworm'

export type OpenShellSettings = {
  enabled: boolean
  /** OCI image with Node.js 18+, npm and git; empty uses DEFAULT_OPENSHELL_IMAGE. */
  image: string
  /** Empty uses the CLI's active gateway. */
  gateway: string
  policyPath: string
  /** Space-separated OpenShell provider names attached at create. */
  providers: string
}

export type OpenShellGlobalSettings = {
  /** Built-in NVIDIA OpenShell sandboxes under Run on; read through normalizeOpenShellSettings. */
  openShell?: OpenShellSettings
}

export const DEFAULT_OPENSHELL_SETTINGS: OpenShellSettings = {
  enabled: false,
  image: '',
  gateway: '',
  policyPath: '',
  providers: ''
}

// A bad field falls back to its default instead of discarding the rest of the settings.
const OpenShellSettingsSchema = lazyZodSchema(() =>
  z.object({
    enabled: z.boolean().catch(false),
    image: z.string().trim().catch(''),
    gateway: z.string().trim().catch(''),
    policyPath: z.string().trim().catch(''),
    providers: z.string().catch('')
  })
)

/** Persisted settings are plain JSON, so every field is coerced and trimmed at the boundary. */
export function normalizeOpenShellSettings(value: unknown): OpenShellSettings {
  const parsed = OpenShellSettingsSchema.safeParse(value)
  const input = parsed.success ? parsed.data : DEFAULT_OPENSHELL_SETTINGS
  return { ...input, providers: parseOpenShellProviders(input.providers).join(' ') }
}

/** The settings-write slice for `openShell`; empty when the update does not touch it. */
export function openShellSettingsUpdate(updates: { openShell?: unknown }): {
  openShell?: OpenShellSettings
} {
  return 'openShell' in updates ? { openShell: normalizeOpenShellSettings(updates.openShell) } : {}
}

export function buildOpenShellRecipe(): OrcaVmRecipe {
  return {
    id: OPENSHELL_RECIPE_ID,
    name: 'NVIDIA OpenShell sandbox',
    description: 'A policy-enforced OpenShell sandbox per workspace, reached over SSH.',
    create: OPENSHELL_RECIPE_COMMAND,
    destroy: OPENSHELL_RECIPE_COMMAND,
    timeoutSeconds: { create: 900, destroy: 120 }
  }
}

export function isOpenShellRecipe(recipe: Pick<OrcaVmRecipe, 'id' | 'create'>): boolean {
  return recipe.id === OPENSHELL_RECIPE_ID && recipe.create === OPENSHELL_RECIPE_COMMAND
}

/** Built-in environments run Orca's own driver, not repo scripts, so there is nothing to trust. */
export function vmRecipeNeedsTrust(
  recipes: readonly Pick<OrcaVmRecipe, 'id' | 'create'>[],
  recipeId: string
): boolean {
  const recipe = recipes.find((entry) => entry.id === recipeId)
  return !recipe || !isOpenShellRecipe(recipe)
}

export function listOpenShellRecipes(settings: unknown): OrcaVmRecipe[] {
  const normalized = normalizeOpenShellSettings(settings)
  return normalized.enabled ? [buildOpenShellRecipe()] : []
}

export function parseOpenShellProviders(providers: string): string[] {
  return providers.split(/\s+/).filter(Boolean)
}
