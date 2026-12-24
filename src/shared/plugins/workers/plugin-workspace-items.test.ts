import { describe, expect, it } from 'vitest'
import {
  PLUGIN_WORKSPACE_ITEMS_PER_WORKSPACE_LIMIT,
  pluginWorkspaceItemSchema
} from '../contributions/plugin-workspace-item-contribution'
import { parsePluginManifest } from '../manifest/plugin-manifest'
import { PLUGIN_HOST_API } from './plugin-host-api'

const baseManifest = {
  manifestVersion: 2 as const,
  execution: 'trusted-worker' as const,
  id: 'docs',
  name: 'Docs',
  version: '1.0.0',
  publisher: 'demo',
  engines: { orca: '>=1.4.301' },
  main: 'index.js',
  capabilities: [{ kind: 'workspace:read' as const }],
  contributes: {
    commands: [{ id: 'docs.open', title: 'Open doc' }],
    workspaceItems: [{ id: 'links', title: 'Links' }]
  }
}

describe('workspaceItems manifest and host API', () => {
  it('accepts valid workspaceItems and rejects duplicates or missing main', () => {
    expect(parsePluginManifest(baseManifest).ok).toBe(true)

    const duplicate = parsePluginManifest({
      ...baseManifest,
      contributes: {
        ...baseManifest.contributes,
        workspaceItems: [
          { id: 'links', title: 'Links' },
          { id: 'links', title: 'Duplicate' }
        ]
      }
    })
    expect(duplicate.ok).toBe(false)

    const { main: _main, ...withoutMain } = baseManifest
    expect(parsePluginManifest(withoutMain).ok).toBe(false)
  })

  it('caps args keys and serialized byte size', () => {
    const valid = pluginWorkspaceItemSchema.safeParse({
      id: 'item-1',
      text: 'Spec',
      command: 'docs.open',
      args: { docId: 'abc', page: 2, pinned: true }
    })
    expect(valid.success).toBe(true)

    const tooManyKeys = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, i]))
    expect(
      pluginWorkspaceItemSchema.safeParse({
        id: 'item-1',
        text: 'Spec',
        command: 'docs.open',
        args: tooManyKeys
      }).success
    ).toBe(false)

    expect(
      pluginWorkspaceItemSchema.safeParse({
        id: 'item-1',
        text: 'Spec',
        command: 'docs.open',
        args: { a: 'x'.repeat(512), b: 'y'.repeat(512) }
      }).success
    ).toBe(false)

    // Multi-byte UTF-8 text exceeds 1024 bytes even when UTF-16 length is well below 1024.
    expect(
      pluginWorkspaceItemSchema.safeParse({
        id: 'item-1',
        text: 'Spec',
        command: 'docs.open',
        args: { a: '中'.repeat(400) }
      }).success
    ).toBe(false)
  })

  it('caps items per workspace and rejects duplicate item ids on workspace.setItems', () => {
    const params = PLUGIN_HOST_API['workspace.setItems'].params
    const makeItems = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        id: `item-${i}`,
        text: `Item ${i}`,
        command: 'docs.open'
      }))

    expect(
      params.safeParse({
        workspaceId: 'ws-1',
        items: makeItems(PLUGIN_WORKSPACE_ITEMS_PER_WORKSPACE_LIMIT)
      }).success
    ).toBe(true)
    expect(
      params.safeParse({
        workspaceId: 'ws-1',
        items: makeItems(PLUGIN_WORKSPACE_ITEMS_PER_WORKSPACE_LIMIT + 1)
      }).success
    ).toBe(false)
    expect(
      params.safeParse({
        workspaceId: 'ws-1',
        items: [
          { id: 'dup', text: 'First', command: 'docs.open' },
          { id: 'dup', text: 'Second', command: 'docs.open' }
        ]
      }).success
    ).toBe(false)
  })
})
