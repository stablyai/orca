import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { ORCA_VM_RECIPE_ID_PATTERN } from '../../workspace-setup/orca-vm-recipe-id'
import type { RuntimeWorktreeCreateResult } from '../catalog/runtime-worktree-contracts'
import type { EphemeralVmCheckoutMode } from '../../workspace-setup/orca-yaml-hook-types'

export const WorkspaceProviderTargetSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z
      .object({ kind: z.literal('recipe'), id: z.string().regex(ORCA_VM_RECIPE_ID_PATTERN) })
      .strict(),
    z
      .object({
        kind: z.literal('plugin'),
        pluginKey: z.string().min(1).max(256),
        id: z.string().regex(ORCA_VM_RECIPE_ID_PATTERN)
      })
      .strict()
  ])
)

export type WorkspaceProviderTarget = z.infer<typeof WorkspaceProviderTargetSchema>

export function parseWorkspaceTarget(raw: string): WorkspaceProviderTarget | string {
  const value = raw.trim()
  if (!value) {
    throw new Error('--on needs a host, recipe:<id>, or plugin:<plugin>/<id>.')
  }
  if (value.startsWith('recipe:')) {
    const target = WorkspaceProviderTargetSchema.safeParse({ kind: 'recipe', id: value.slice(7) })
    if (target.success) {
      return target.data
    }
    throw new Error('--on recipe:<id> needs a valid orca.yaml recipe ID.')
  }
  if (value.startsWith('plugin:')) {
    const slash = value.lastIndexOf('/')
    const target = WorkspaceProviderTargetSchema.safeParse({
      kind: 'plugin',
      pluginKey: slash > 7 ? value.slice(7, slash) : '',
      id: value.slice(slash + 1)
    })
    if (target.success) {
      return target.data
    }
    throw new Error('--on plugin:<plugin>/<id> needs a plugin key and a valid recipe ID.')
  }
  return value
}

export function formatWorkspaceProviderTarget(target: WorkspaceProviderTarget): string {
  return target.kind === 'plugin'
    ? `plugin:${target.pluginKey}/${target.id}`
    : `recipe:${target.id}`
}

export type ProviderWorktreeCreateResult = RuntimeWorktreeCreateResult & {
  schemaVersion: 1
  host: {
    id: `runtime:${string}`
    origin: { target: string; runtimeId: string }
    lifecycle: 'per-workspace'
    state: 'running'
    checkoutMode: EphemeralVmCheckoutMode
  }
  hostWarnings?: string[]
}
