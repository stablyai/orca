import { expect, it } from 'vitest'
import { toSearchShortcutPluginOwners } from './search-shortcut-plugin-owners'

it('drops an inactive floating alias but keeps an active one blocking Mod+K', () => {
  const alias = {
    pluginKey: 'acme.tools',
    id: 'float',
    title: 'Float',
    keybindings: [{ key: 'Mod+K' }],
    handler: { type: 'built-in', action: 'floatingTerminal.toggle' }
  }
  expect(toSearchShortcutPluginOwners([alias], false)).toEqual([])
  expect(toSearchShortcutPluginOwners([alias], true)).toEqual([
    { actionId: 'plugin:acme.tools/float', title: 'Float', defaultBindings: ['Mod+K'] }
  ])
})
