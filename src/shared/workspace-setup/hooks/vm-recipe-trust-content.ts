import type { OrcaHooks } from '../orca-yaml-hook-types'

/** The environment recipe commands a vmRecipe trust approval covers. */
export function getVmRecipeTrustContent(yamlHooks: OrcaHooks | null): string {
  return (yamlHooks?.environmentRecipes ?? [])
    .map((recipe) =>
      [
        `# environmentRecipes.${recipe.id}`,
        `name: ${recipe.name}`,
        recipe.checkoutMode ? `checkoutMode: ${recipe.checkoutMode}` : null,
        recipe.passEnv ? `passEnv: ${JSON.stringify(recipe.passEnv)}` : null,
        recipe.timeoutSeconds ? `timeoutSeconds: ${JSON.stringify(recipe.timeoutSeconds)}` : null,
        recipe.description ? `description: ${recipe.description}` : null,
        `create: ${recipe.create}`,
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
    .join('\n\n')
}
