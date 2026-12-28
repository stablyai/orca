import { describe, expect, it } from 'vitest'
import {
  PLUGIN_DECLARATIVE_CATALOG,
  PLUGIN_DECLARATIVE_INTERACTIVE_COMPONENTS
} from './plugin-declarative-catalog'
import {
  PLUGIN_DECLARATIVE_CATALOG_VERSION,
  PLUGIN_DECLARATIVE_COMPONENT_PROPS,
  PLUGIN_DECLARATIVE_VALUE_CONTROLS
} from './plugin-declarative-message-names'
import { parsePluginDeclarativeTree } from './plugin-declarative-tree'
import { atom, read, set } from './runtime/declarative-atoms'
import { h } from './runtime/declarative-elements'
import { createOrcaSdk } from './runtime/declarative-sdk'
import { createMockHost } from './testing/testing-host'
import { mountPanel } from './testing/testing-panel'

const options = [
  { value: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', description: 'Anthropic' },
  { value: 'google/gemini-2.5-pro', label: 'Gemini 2.5 Pro', description: 'Google' },
  { value: 'openai/gpt-5', label: 'GPT-5', disabled: true }
]

describe('Combobox (catalog 5)', () => {
  it('keeps its options and drops props the schema does not know', () => {
    const parsed = parsePluginDeclarativeTree({
      type: 'Combobox',
      props: {
        label: 'Model',
        placeholder: 'Pick a model…',
        searchPlaceholder: 'Search models…',
        emptyText: 'No models',
        options,
        onChange: { $callback: 'c1' },
        // Not on Combobox: only the props schema decides what reaches the renderer.
        onFocus: { $callback: 'c2' }
      },
      children: []
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) {
      return
    }
    expect(parsed.tree).toEqual({
      type: 'Combobox',
      props: {
        label: 'Model',
        placeholder: 'Pick a model…',
        searchPlaceholder: 'Search models…',
        emptyText: 'No models',
        options,
        onChange: { $callback: 'c1' }
      },
      children: []
    })
    expect(parsed.warnings).toContain('Combobox: ignored unknown prop "onFocus"')
  })

  it('matches what plugins feature-detect: ui.has, catalog 5, value control and prop parity', () => {
    const sdk = createOrcaSdk({ bridge: () => null, theme: () => ({ colorScheme: 'dark' }) })
    expect(PLUGIN_DECLARATIVE_CATALOG_VERSION).toBe(5)
    expect(sdk.ui.catalog).toBe(5)
    expect(sdk.ui.has('Combobox')).toBe(true)
    expect(sdk.ui.has('Combobox', 'searchPlaceholder')).toBe(true)
    expect(sdk.ui.has('Combobox', 'onFocus')).toBe(false)
    expect(PLUGIN_DECLARATIVE_VALUE_CONTROLS.Combobox).toEqual({
      value: 'value',
      change: 'onChange'
    })
    expect(PLUGIN_DECLARATIVE_INTERACTIVE_COMPONENTS.has('Combobox')).toBe(true)
    const schemaProps = Object.keys(PLUGIN_DECLARATIVE_CATALOG.Combobox.props.shape)
      .filter((name) => name !== '$edit')
      .sort()
    expect([...PLUGIN_DECLARATIVE_COMPONENT_PROPS.Combobox].sort()).toEqual(schemaProps)
  })

  it('mounts in the test kit and answers a pick the way Select does: value, onChange and $edit', async () => {
    const picked = atom('combobox-picked', '')
    function Panel() {
      return h(
        'Stack',
        {},
        h('Combobox', {
          label: 'Model',
          options,
          value: read(picked),
          onChange: (next: string) => set(picked, next)
        }),
        h('Text', {}, read(picked))
      )
    }
    const view = await mountPanel(Panel, { host: createMockHost({}, []) })
    const before = view.find({ role: 'combobox' })
    expect(before?.type).toBe('Combobox')
    expect(before?.props.value).toBe('')
    expect(before?.props.$edit).toBe(0)
    await view.select({ role: 'combobox' }, 'anthropic/claude-sonnet-4')
    expect(read(picked)).toBe('anthropic/claude-sonnet-4')
    const after = view.find({ role: 'combobox' })
    expect(after?.props.value).toBe('anthropic/claude-sonnet-4')
    expect(after?.props.$edit).toBe(1)
    expect(view.valueOf({ role: 'combobox' })).toBe('anthropic/claude-sonnet-4')
    expect(view.find({ role: 'text', text: 'anthropic/claude-sonnet-4' })).not.toBeNull()
    expect(view.errors).toEqual([])
    expect(view.warnings).toEqual([])
    await view.unmount()
  })

  it('seeds an uncontrolled pick from defaultValue, refuses a disabled option and reports the next pick', async () => {
    const picked = atom('combobox-default-picked', '')
    const calls: string[] = []
    function Panel() {
      return h(
        'Stack',
        {},
        h('Combobox', {
          label: 'Model',
          options,
          defaultValue: 'anthropic/claude-sonnet-4',
          onChange: (next: string) => {
            calls.push(next)
            set(picked, next)
          }
        }),
        h('Text', {}, read(picked))
      )
    }
    const view = await mountPanel(Panel, { host: createMockHost({}, []) })
    expect(view.valueOf({ role: 'combobox' })).toBe('anthropic/claude-sonnet-4')
    await expect(view.select({ role: 'combobox' }, 'openai/gpt-5')).rejects.toThrow(
      'has no enabled option'
    )
    await view.select({ role: 'combobox' }, 'anthropic/claude-sonnet-4')
    expect(calls).toEqual([])
    await view.select({ role: 'combobox' }, 'google/gemini-2.5-pro')
    expect(read(picked)).toBe('google/gemini-2.5-pro')
    expect(calls).toEqual(['google/gemini-2.5-pro'])
    await view.select({ role: 'combobox' }, 'google/gemini-2.5-pro')
    expect(calls).toEqual(['google/gemini-2.5-pro'])
    expect(view.valueOf({ role: 'combobox' })).toBe('google/gemini-2.5-pro')
    expect(view.find({ role: 'combobox' })?.props.value).toBeUndefined()
    expect(view.errors).toEqual([])
    await view.unmount()
  })

  it('rejects option values that are blank or collide once trimmed, as cmdk trims item values', () => {
    for (const invalid of [
      [
        { value: 'claude', label: 'Claude' },
        { value: ' claude ', label: 'Claude again' }
      ],
      [{ value: '   ', label: 'Blank' }]
    ]) {
      const parsed = parsePluginDeclarativeTree({
        type: 'Combobox',
        props: { label: 'Model', options: invalid },
        children: []
      })
      expect(parsed.ok).toBe(true)
      if (!parsed.ok) {
        return
      }
      expect(parsed.warnings).toContain('Combobox: ignored invalid options')
      expect(parsed.tree).toEqual({
        type: 'Unsupported',
        props: { name: 'Combobox' },
        children: []
      })
    }
  })

  it('refuses a read-only Combobox even when the value is the one it already shows', async () => {
    function Panel() {
      return h('Combobox', {
        label: 'Model',
        options,
        value: 'anthropic/claude-sonnet-4'
      })
    }
    const view = await mountPanel(Panel, { host: createMockHost({}, []) })
    await expect(view.select({ role: 'combobox' }, 'anthropic/claude-sonnet-4')).rejects.toThrow(
      'is read-only'
    )
    await view.unmount()
  })
})
