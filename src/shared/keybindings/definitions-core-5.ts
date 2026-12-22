import type { KeybindingDefinition, KeybindingScope } from './types'
import { platformBindings } from './definitions-support'

// These run wherever focus is on a bot's page, so a chord shared with any of its panes would fire twice.
const BOT_CHAT_CONFLICT_GROUPS: readonly KeybindingScope[] = [
  'global',
  'tabs',
  'terminal',
  'chat',
  'botItem'
]

export const KEYBINDING_DEFINITION_CORE_5: readonly KeybindingDefinition[] = [
  {
    id: 'bot.newSideChat',
    title: 'New side chat with this bot',
    group: 'Bots',
    scope: 'global',
    conflictGroups: BOT_CHAT_CONFLICT_GROUPS,
    searchKeywords: ['shortcut', 'bot', 'chat', 'side chat', 'new'],
    // macOS only: Ctrl+Alt is AltGr on Windows/Linux. Not ⌘⌥N: Option+N is a dead key, which the composer keeps.
    implicitDefaultYields: true,
    defaultBindings: { darwin: ['Mod+Alt+O'], linux: [], win32: [] },
    allowInTextField: 'non-default-chords',
    runsInChatPrompt: true
  },
  {
    id: 'bot.openHome',
    title: 'Go to this bot’s Home Chat',
    group: 'Bots',
    scope: 'global',
    conflictGroups: BOT_CHAT_CONFLICT_GROUPS,
    searchKeywords: ['shortcut', 'bot', 'chat', 'home'],
    defaultBindings: platformBindings([]),
    allowInTextField: 'non-default-chords',
    runsInChatPrompt: true
  },
  {
    id: 'bot.search',
    title: 'Search bots',
    group: 'Bots',
    scope: 'global',
    conflictGroups: BOT_CHAT_CONFLICT_GROUPS,
    searchKeywords: ['shortcut', 'bot', 'switch', 'search', 'palette', 'jump'],
    defaultBindings: platformBindings([]),
    allowInTextField: 'non-default-chords',
    runsInChatPrompt: true
  },
  {
    id: 'botChat.navigateUp',
    title: 'Previous chat with this bot',
    group: 'Bots',
    scope: 'global',
    conflictGroups: BOT_CHAT_CONFLICT_GROUPS,
    searchKeywords: ['shortcut', 'bot', 'chat', 'previous', 'up'],
    defaultBindings: platformBindings([]),
    allowInTextField: 'non-default-chords',
    runsInChatPrompt: true
  },
  {
    id: 'botChat.navigateDown',
    title: 'Next chat with this bot',
    group: 'Bots',
    scope: 'global',
    conflictGroups: BOT_CHAT_CONFLICT_GROUPS,
    searchKeywords: ['shortcut', 'bot', 'chat', 'next', 'down'],
    defaultBindings: platformBindings([]),
    allowInTextField: 'non-default-chords',
    runsInChatPrompt: true
  }
]
