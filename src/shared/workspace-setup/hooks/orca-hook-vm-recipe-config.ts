import type { OrcaHooks } from '../orca-yaml-hook-types'

/** The environment recipe commands and build-stage secrets a vmRecipe trust approval covers. */
export function getVmRecipeTrustContent(yamlHooks: OrcaHooks | null): string {
  const recipes = (yamlHooks?.environmentRecipes ?? []).map((recipe) =>
    [
      `# environmentRecipes.${recipe.id}`,
      `name: ${recipe.name}`,
      recipe.description ? `description: ${recipe.description}` : null,
      recipe.checkoutMode ? `checkoutMode: ${recipe.checkoutMode}` : null,
      recipe.passEnv ? `passEnv: ${recipe.passEnv.join(', ')}` : null,
      `create: ${recipe.create}`,
      recipe.beforeSuspend ? `beforeSuspend: ${recipe.beforeSuspend}` : null,
      recipe.suspend ? `suspend: ${recipe.suspend}` : null,
      recipe.resume ? `resume: ${recipe.resume}` : null,
      recipe.destroyDisabled
        ? 'destroy: none'
        : recipe.destroy
          ? `destroy: ${recipe.destroy}`
          : null
    ]
      .filter((entry): entry is string => entry !== null)
      .join('\n')
  )
  if (recipes.length === 0) {
    return ''
  }
  const buildSecrets = (yamlHooks?.secrets ?? [])
    .filter((secret) => secret.stage === 'build' || secret.stage === 'both')
    .map((secret) => `${secret.name} (${secret.stage})`)
  if (buildSecrets.length > 0) {
    recipes.push(['# buildSecrets', ...buildSecrets].join('\n'))
  }
  return recipes.join('\n\n')
}
