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

  it('mounts in the test kit, finds its role and reports a pick through onChange', async () => {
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
    expect(view.find({ role: 'combobox' })?.type).toBe('Combobox')
    await view.select({ role: 'combobox' }, 'anthropic/claude-sonnet-4')
    expect(read(picked)).toBe('anthropic/claude-sonnet-4')
    expect(view.find({ role: 'text' })?.text).toBe('anthropic/claude-sonnet-4')
    expect(view.errors).toEqual([])
    expect(view.warnings).toEqual([])
    await view.unmount()
  })
})
