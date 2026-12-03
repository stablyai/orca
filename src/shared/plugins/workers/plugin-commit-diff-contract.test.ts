import { describe, expect, it } from 'vitest'
import { getPluginHostMethodSpec } from './plugin-host-api'

const params = {
  workspaceId: 'identity:checkout',
  repoRoot: 'C:/projects/repository',
  commitId: 'a'.repeat(40)
}

describe('the plugin commit diff contract', () => {
  it('accepts full Git object IDs and a changed file path', () => {
    const method = getPluginHostMethodSpec('editor.openCommitDiff')
    expect(method?.params.safeParse(params).success).toBe(true)
    expect(
      method?.params.safeParse({ ...params, commitId: 'a'.repeat(64), path: 'src/new name.ts' })
        .success
    ).toBe(true)
    expect(method?.capability).toBe('workspace:write')
    expect(method?.surfaces).toEqual(['worker'])
  })

  it.each([
    { commitId: 'HEAD' },
    { commitId: 'abc123' },
    { commitId: '--help' },
    { path: '../outside' },
    { path: String.raw`dir\..\..\outside` },
    { path: 'C:/outside' },
    { path: '/outside' },
    { path: 'dir/file\0.txt' },
    { repoRoot: '' },
    { repoRoot: 'relative/root' }
  ])('refuses a malformed commit diff target %j', (invalid) => {
    const method = getPluginHostMethodSpec('editor.openCommitDiff')
    expect(method?.params.safeParse({ ...params, ...invalid }).success).toBe(false)
  })
})
