import { describe, expect, it } from 'vitest'
import { parsePluginDeclarativeTree } from './plugin-declarative-tree'

describe('parsePluginDeclarativeTree placeholders', () => {
  it('checks the byte budget when an unknown component follows a rejected prop', () => {
    const text = Array.from({ length: 31 }, () => 'x'.repeat(16384))
    text.push('x'.repeat(15958))
    const tree = {
      type: 'Stack',
      children: [
        { type: 'Text', children: text },
        { type: 'Tree', props: { items: [] } },
        { type: 'FutureWidget' }
      ]
    }
    expect(parsePluginDeclarativeTree(tree).ok).toBe(true)

    text[31] = 'x'.repeat(15972)
    expect(parsePluginDeclarativeTree(tree)).toEqual({
      ok: false,
      error: 'tree.children.2: tree exceeds 524288 bytes'
    })
  })

  it('keeps safe reasons for refused known components apart from unknown components', () => {
    const items = Array.from({ length: 2001 }, (_, index) => ({
      key: `item-${index}`,
      label: `Item ${index}`
    }))
    const privateKey = 'private-customer-name'
    const parsed = parsePluginDeclarativeTree({
      type: 'Stack',
      children: [
        { type: 'Tree', props: { label: 'Notes', items } },
        {
          type: 'Tree',
          props: {
            label: 'Duplicates',
            items: [
              { key: privateKey, label: 'First' },
              { key: privateKey, label: 'Second' }
            ]
          }
        },
        { type: 'Tree', props: { items: [] } },
        { type: 'Text', props: { tone: privateKey }, children: ['Still visible'] },
        { type: 'FutureWidget' }
      ]
    })
    if (!parsed.ok || parsed.tree?.type !== 'Stack') {
      throw new Error('Expected a panel with placeholders')
    }

    expect(parsed.tree.children).toEqual([
      {
        type: 'Unsupported',
        props: { name: 'Tree', reason: 'items: more than 2000 items' },
        children: []
      },
      {
        type: 'Unsupported',
        props: { name: 'Tree', reason: 'items: duplicate item key' },
        children: []
      },
      {
        type: 'Unsupported',
        props: { name: 'Tree', reason: 'missing required label' },
        children: []
      },
      { type: 'Text', props: {}, children: ['Still visible'] },
      { type: 'Unsupported', props: { name: 'FutureWidget' }, children: [] }
    ])
    expect(parsed.warnings).toEqual([
      'Tree: ignored invalid items: more than 2000 items',
      'Tree: items: more than 2000 items; showing a placeholder',
      'Tree: ignored invalid items: duplicate item key',
      'Tree: items: duplicate item key; showing a placeholder',
      'Tree: missing required label; showing a placeholder',
      'Text: ignored invalid tone: invalid value',
      'unknown component FutureWidget; showing a placeholder'
    ])
    expect(JSON.stringify(parsed)).not.toContain(privateKey)
  })

  it('counts a Tree level only when it holds items', () => {
    const nested = (childrenAtLeaf: unknown[]) => {
      let item: { key: string; label: string; children?: unknown[] } = {
        key: 'level-16',
        label: 'Level 16',
        children: childrenAtLeaf
      }
      for (let level = 15; level >= 1; level--) {
        item = { key: `level-${level}`, label: `Level ${level}`, children: [item] }
      }
      return { type: 'Tree', props: { label: 'Notes', items: [item] } }
    }
    expect(parsePluginDeclarativeTree(nested([]))).toMatchObject({ ok: true, warnings: [] })
    expect(parsePluginDeclarativeTree(nested([{ key: 'level-17', label: 'Level 17' }]))).toEqual(
      expect.objectContaining({
        ok: true,
        warnings: expect.arrayContaining([
          'Tree: items: items nest deeper than 16; showing a placeholder'
        ])
      })
    )
  })
})
