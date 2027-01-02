import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { ORCA_VM_RECIPE_ID_PATTERN, ORCA_VM_RECIPE_ID_RULE } from '../../workspace-setup/orca-yaml'
import type { OrcaVmRecipe } from '../../workspace-setup/orca-yaml-hook-types'

const recipeCommandSchema = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .max(32 * 1024)
    .refine((value) => !value.includes('\0'), 'must not contain NUL bytes')
)

const pluginVmRecipeArtifactSchema = lazyZodSchema(() =>
  z
    .object({
      schemaVersion: z.literal(1),
      id: z.string().regex(ORCA_VM_RECIPE_ID_PATTERN, ORCA_VM_RECIPE_ID_RULE),
      name: z.string().trim().min(1).max(128),
      description: z.string().trim().min(1).max(1024).optional(),
      checkoutMode: z.enum(['orca-worktree', 'provisioned-root']).optional(),
      create: recipeCommandSchema,
      beforeSuspend: recipeCommandSchema.optional(),
      suspend: recipeCommandSchema.optional(),
      resume: recipeCommandSchema.optional(),
      destroy: z.union([recipeCommandSchema, z.literal('none')]).optional()
    })
    .strict()
    .superRefine((recipe, ctx) => {
      if (Boolean(recipe.suspend) !== Boolean(recipe.resume)) {
        ctx.addIssue({
          code: 'custom',
          path: recipe.suspend ? ['resume'] : ['suspend'],
          message: 'suspend and resume must be declared together'
        })
      }
      if (recipe.beforeSuspend && !recipe.suspend) {
        ctx.addIssue({
          code: 'custom',
          path: ['suspend'],
          message: 'beforeSuspend requires suspend and resume'
        })
      }
    })
)

type PluginVmRecipeCommand = {
  phase: 'create' | 'beforeSuspend' | 'suspend' | 'resume' | 'destroy'
  command: string
}

export function parsePluginVmRecipeArtifact(raw: string): OrcaVmRecipe {
  const parsed = pluginVmRecipeArtifactSchema.parse(JSON.parse(raw))
  const destroyDisabled = parsed.destroy === 'none'
  return {
    id: parsed.id,
    name: parsed.name,
    create: parsed.create,
    ...(parsed.checkoutMode ? { checkoutMode: parsed.checkoutMode } : {}),
    ...(parsed.description ? { description: parsed.description } : {}),
    ...(parsed.beforeSuspend ? { beforeSuspend: parsed.beforeSuspend } : {}),
    ...(parsed.suspend ? { suspend: parsed.suspend } : {}),
    ...(parsed.resume ? { resume: parsed.resume } : {}),
    ...(parsed.destroy && !destroyDisabled ? { destroy: parsed.destroy } : {}),
    ...(destroyDisabled ? { destroyDisabled: true } : {})
  }
}

export function listPluginVmRecipeCommands(recipe: OrcaVmRecipe): PluginVmRecipeCommand[] {
  return [
    { phase: 'create', command: recipe.create },
    ...(recipe.beforeSuspend
      ? [{ phase: 'beforeSuspend' as const, command: recipe.beforeSuspend }]
      : []),
    ...(recipe.suspend ? [{ phase: 'suspend' as const, command: recipe.suspend }] : []),
    ...(recipe.resume ? [{ phase: 'resume' as const, command: recipe.resume }] : []),
    ...(recipe.destroy
      ? [{ phase: 'destroy' as const, command: recipe.destroy }]
      : recipe.destroyDisabled
        ? [{ phase: 'destroy' as const, command: 'none' }]
        : [])
  ]
}
