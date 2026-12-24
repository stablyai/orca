import type { OrcaHooks } from '../orca-yaml-hook-types'

/** Review and hash the same snapshot, including the recipe's environment allowlist. */
export function getVmRecipeTrustContent(yamlHooks: OrcaHooks | null): string {
  const recipes = yamlHooks?.environmentRecipes
  return recipes?.length ? JSON.stringify(recipes, null, 2) : ''
}
