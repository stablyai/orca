import { describe, expect, it } from 'vitest'
import { PLUGIN_HOST_API } from './plugin-host-api'
import { PLUGIN_EDITOR_LOCATOR_MAX_LENGTH } from './plugin-host-api-workspace-methods'

describe('editor.open locator schema', () => {
  const params = PLUGIN_HOST_API['editor.open'].params

  it('accepts a valid locator and omits it when absent', () => {
    expect(params.safeParse({ workspaceId: 'ws-1', path: 'docs/a.json' }).success).toBe(true)
    expect(
      params.safeParse({ workspaceId: 'ws-1', path: 'docs/a.json', locator: 'block:abc_123' })
        .success
    ).toBe(true)
  })

  it('rejects empty, oversized, and control-character locators', () => {
    expect(
      params.safeParse({ workspaceId: 'ws-1', path: 'docs/a.json', locator: '' }).success
    ).toBe(false)
    expect(
      params.safeParse({
        workspaceId: 'ws-1',
        path: 'docs/a.json',
        locator: 'x'.repeat(PLUGIN_EDITOR_LOCATOR_MAX_LENGTH + 1)
      }).success
    ).toBe(false)
    expect(
      params.safeParse({ workspaceId: 'ws-1', path: 'docs/a.json', locator: 'a\u0000b' }).success
    ).toBe(false)
    expect(
      params.safeParse({ workspaceId: 'ws-1', path: 'docs/a.json', locator: 'a\nb' }).success
    ).toBe(false)
  })
})
