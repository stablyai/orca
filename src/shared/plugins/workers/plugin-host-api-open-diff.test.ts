import { describe, expect, it, vi } from 'vitest'
import { PLUGIN_HOST_API_MINOR, getPluginHostMethodSpec } from './plugin-host-api'
import { PLUGIN_HOST_API_MINOR_SINCE } from './plugin-host-api-releases'
import { PLUGIN_HOST_API_1_13_SINCE } from './plugin-host-api-1-13'

// 浏览器会外置 Node 内置模块，共享参数校验必须在没有路径 API 时可用。
vi.mock('node:path', () => ({}))

// Contract of `editor.openDiff`: the surfaces, capability and params a plugin may rely on, and the
// release table entry that makes `engines.orca` validation see minor 13.

const spec = getPluginHostMethodSpec('editor.openDiff')
if (!spec) {
  throw new Error('editor.openDiff is missing from the host API')
}

const commitTarget = 'a'.repeat(40)

describe('editor.openDiff contract', () => {
  it('TC-001-1 is a worker-only mutation behind workspace:write, since host API 13', () => {
    expect(spec.surfaces).toEqual(['worker'])
    expect(spec.capability).toBe('workspace:write')
    expect(spec.since).toBe(13)
    expect(spec.mutation).toBe(true)
    expect(spec.scope).toBe('any-workspace')
    expect(PLUGIN_HOST_API_MINOR).toBeGreaterThanOrEqual(13)
    expect(PLUGIN_HOST_API_1_13_SINCE).toBe('1.4.284')
    expect(PLUGIN_HOST_API_MINOR_SINCE[13]).toBe(PLUGIN_HOST_API_1_13_SINCE)
  })

  it('TC-001-2 accepts a working-tree target with optional staged and a commit target alone', () => {
    expect(
      spec.params.safeParse({
        workspaceId: 'ws-1',
        repo: '',
        path: 'src/a.ts',
        target: 'WIP'
      }).success
    ).toBe(true)
    expect(
      spec.params.safeParse({
        workspaceId: 'ws-1',
        repo: 'pkg/sub',
        path: 'src/a.ts',
        target: 'WIP',
        staged: true
      }).success
    ).toBe(true)
    expect(
      spec.params.safeParse({
        workspaceId: 'ws-1',
        repo: '',
        path: 'src/a.ts',
        target: commitTarget
      }).success
    ).toBe(true)
    // A staged rename names its original so the tab's original side reads the old blob.
    expect(
      spec.params.safeParse({
        workspaceId: 'ws-1',
        repo: '',
        path: 'src/new.ts',
        target: 'WIP',
        staged: true,
        oldPath: 'src/old.ts'
      }).success
    ).toBe(true)
  })

  it('TC-001-3 refuses invalid paths, targets and repositories', () => {
    const parse = (patch: Record<string, unknown>) =>
      spec.params.safeParse({
        workspaceId: 'ws-1',
        repo: '',
        path: 'src/a.ts',
        target: 'WIP',
        ...patch
      }).success

    expect(parse({ path: '' })).toBe(false)
    expect(parse({ path: '/abs/a.ts' })).toBe(false)
    expect(parse({ path: '../a.ts' })).toBe(false)
    expect(parse({ path: '-a.ts' })).toBe(false)
    expect(parse({ target: 'deadbeef' })).toBe(false)
    expect(parse({ target: `${commitTarget}0` })).toBe(false)
    expect(parse({ repo: '/abs' })).toBe(false)
    expect(parse({ repo: '../other' })).toBe(false)
    for (const repo of ['..', 'a/./b', 'a/../b', 'a//b', 'a/', 'a\\b', 'C:/repo']) {
      expect(parse({ repo }), repo).toBe(false)
    }
    expect(parse({ repo: '.' })).toBe(true)
    expect(parse({ repo: '.config/sub' })).toBe(true)
    expect(parse({ repo: 'C:pkg' })).toBe(true)
    expect(parse({ target: commitTarget, staged: true })).toBe(false)
    expect(parse({ target: commitTarget, oldPath: 'src/old.ts' })).toBe(false)
    expect(parse({ oldPath: '../old.ts' })).toBe(false)
    expect(parse({ staged: 'yes' })).toBe(false)
  })
})
