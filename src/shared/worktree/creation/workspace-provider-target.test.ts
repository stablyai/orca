import { describe, expect, it } from 'vitest'
import { WorktreeCreate } from '../../rpc-contract/workspaces/worktree-create-params'
import { parseWorkspaceTarget, WorkspaceProviderTargetSchema } from './workspace-provider-target'

describe('workspace provider targets', () => {
  it('keeps recipe and plugin namespaces distinct and rejects malformed provider targets', () => {
    expect(parseWorkspaceTarget('recipe:dev')).toEqual({ kind: 'recipe', id: 'dev' })
    expect(parseWorkspaceTarget('plugin:acme.tools/dev')).toEqual({
      kind: 'plugin',
      pluginKey: 'acme.tools',
      id: 'dev'
    })
    expect(parseWorkspaceTarget('ssh:dev')).toBe('ssh:dev')
    expect(() => parseWorkspaceTarget('plugin:acme.tools/')).toThrow()
    expect(() => parseWorkspaceTarget('recipe:../dev')).toThrow()
    expect(WorkspaceProviderTargetSchema.safeParse({ kind: 'recipe', id: 'DEV' }).success).toBe(
      false
    )
    expect(
      WorktreeCreate.safeParse({
        repo: 'id:r',
        name: 'task',
        target: { kind: 'plugin', id: 'dev' }
      }).success
    ).toBe(false)
    expect(
      WorktreeCreate.parse({
        repo: 'id:r',
        name: 'task',
        target: parseWorkspaceTarget('plugin:acme.tools/dev')
      }).target
    ).toEqual({ kind: 'plugin', pluginKey: 'acme.tools', id: 'dev' })
  })
})
