import type { KeybindingDefinition } from './types'
import { platformBindings } from './definitions-support'

function editorCommand(
  id: KeybindingDefinition['id'],
  title: string,
  fileEditorCommand: string,
  keywords: string[],
  defaultBindings: KeybindingDefinition['defaultBindings']
): KeybindingDefinition {
  return {
    id,
    title,
    group: 'Editors',
    scope: 'editor',
    // The window and tab routers can claim a chord before it reaches the editor.
    conflictGroups: ['editor', 'global', 'tabs'],
    searchKeywords: ['shortcut', 'editor', ...keywords],
    defaultBindings,
    fileEditorCommand,
    allowBareKeybindings: true
  }
}

export const KEYBINDING_DEFINITION_CORE_3: readonly KeybindingDefinition[] = [
  {
    id: 'browser.reload',
    title: 'Reload Browser Page',
    group: 'Browser',
    scope: 'browser',
    searchKeywords: ['shortcut', 'browser', 'reload', 'refresh'],
    defaultBindings: platformBindings(['Mod+R'])
  },
  {
    id: 'browser.hardReload',
    title: 'Hard Reload Browser Page',
    group: 'Browser',
    scope: 'browser',
    searchKeywords: ['shortcut', 'browser', 'reload', 'refresh', 'cache'],
    defaultBindings: platformBindings(['Mod+Shift+R'])
  },
  {
    id: 'browser.focusAddressBar',
    title: 'Focus Browser Address Bar',
    group: 'Browser',
    scope: 'browser',
    searchKeywords: ['shortcut', 'browser', 'address', 'url', 'location'],
    defaultBindings: platformBindings(['Mod+L'])
  },
  {
    id: 'browser.grabElement',
    title: 'Grab Page Element',
    group: 'Browser',
    scope: 'browser',
    searchKeywords: ['shortcut', 'browser', 'grab', 'copy', 'element'],
    defaultBindings: platformBindings(['Mod+C'])
  },
  {
    id: 'browser.annotateElement',
    title: 'Annotate Page Element',
    group: 'Browser',
    scope: 'browser',
    searchKeywords: ['shortcut', 'browser', 'annotate', 'comment', 'element'],
    // Why: Ctrl+Shift+C is terminal copy on Linux/Windows, including web terminals in the page.
    defaultBindings: {
      darwin: ['Mod+Shift+C'],
      linux: ['Alt+Shift+N'],
      win32: ['Alt+Shift+N']
    }
  },
  {
    id: 'editor.find',
    title: 'Find in editor',
    group: 'Editors',
    scope: 'editor',
    searchKeywords: ['shortcut', 'editor', 'find', 'search'],
    defaultBindings: platformBindings(['Mod+F'])
  },
  editorCommand(
    'editor.findNext',
    'Find next',
    'editor.action.nextMatchFindAction',
    ['find', 'next', 'match'],
    { darwin: ['Mod+G', 'F3'], linux: ['F3'], win32: ['F3'] }
  ),
  editorCommand(
    'editor.findPrevious',
    'Find previous',
    'editor.action.previousMatchFindAction',
    ['find', 'previous', 'match'],
    { darwin: ['Mod+Shift+G', 'Shift+F3'], linux: ['Shift+F3'], win32: ['Shift+F3'] }
  ),
  editorCommand(
    'editor.goToDefinition',
    'Go to definition',
    'editor.action.revealDefinition',
    ['go to', 'definition', 'symbol'],
    platformBindings(['F12'])
  ),
  editorCommand(
    'editor.goToReferences',
    'Go to references',
    'editor.action.goToReferences',
    ['go to', 'references', 'symbol'],
    platformBindings(['Shift+F12'])
  ),
  editorCommand(
    'editor.renameSymbol',
    'Rename symbol',
    'editor.action.rename',
    ['rename', 'symbol'],
    platformBindings(['F2'])
  ),
  editorCommand(
    'editor.formatDocument',
    'Format document',
    'editor.action.formatDocument',
    ['format', 'document'],
    { darwin: ['Alt+Shift+F'], linux: ['Mod+Shift+I'], win32: ['Alt+Shift+F'] }
  ),
  editorCommand(
    'editor.toggleLineComment',
    'Toggle line comment',
    'editor.action.commentLine',
    ['toggle', 'line', 'comment'],
    platformBindings(['Mod+Slash'])
  ),
  {
    id: 'editor.replace',
    title: 'Replace in editor',
    group: 'Editors',
    scope: 'editor',
    searchKeywords: ['shortcut', 'editor', 'replace', 'find', 'search'],
    // Why: match the source editor's native replace shortcut per platform.
    defaultBindings: {
      darwin: ['Mod+Alt+F'],
      linux: ['Mod+H'],
      win32: ['Mod+H']
    }
  },
  {
    id: 'editor.save',
    title: 'Save File',
    group: 'Editors',
    scope: 'editor',
    searchKeywords: ['shortcut', 'editor', 'save'],
    defaultBindings: platformBindings(['Mod+S'])
  },
  {
    id: 'editor.markdownPreview',
    title: 'Show Markdown Preview',
    group: 'Editors',
    scope: 'editor',
    searchKeywords: ['shortcut', 'editor', 'markdown', 'preview'],
    defaultBindings: platformBindings(['Mod+Shift+V'])
  },
  {
    id: 'editor.toggleWordWrap',
    title: 'Toggle Word Wrap',
    group: 'Editors',
    scope: 'editor',
    searchKeywords: ['shortcut', 'editor', 'word wrap', 'wrap', 'long lines', 'soft wrap'],
    // Why: Alt+Z matches VS Code; bare Alt+letter is not AltGr, so it stays cross-platform (#9974).
    defaultBindings: platformBindings(['Alt+Z'])
  },
  {
    id: 'editor.toggleChangesView',
    title: 'Toggle Changes View',
    group: 'Editors',
    scope: 'editor',
    searchKeywords: ['shortcut', 'editor', 'changes', 'diff', 'diff viewer', 'uncommitted', 'edit'],
    // Why: unbound by default so it never collides with existing chords; users opt in via Settings.
    defaultBindings: platformBindings([])
  },
  {
    id: 'editor.copyContext',
    title: 'Copy Context',
    group: 'Editors',
    scope: 'editor',
    searchKeywords: ['shortcut', 'editor', 'copy', 'context'],
    defaultBindings: platformBindings(['Mod+Alt+C'])
  },
  // Why: F7 / Shift+F7 mirror VS Code / JetBrains diff-change nav; function keys are safe bare/Shift, so both opt into allowBareKeybindings.
  {
    id: 'editor.previousChange',
    title: 'Go to Previous Change',
    group: 'Editors',
    scope: 'editor',
    searchKeywords: ['shortcut', 'editor', 'diff', 'change', 'hunk', 'previous'],
    defaultBindings: platformBindings(['Shift+F7']),
    allowBareKeybindings: true
  },
  {
    id: 'editor.nextChange',
    title: 'Go to Next Change',
    group: 'Editors',
    scope: 'editor',
    searchKeywords: ['shortcut', 'editor', 'diff', 'change', 'hunk', 'next'],
    defaultBindings: platformBindings(['F7']),
    allowBareKeybindings: true
  },
  {
    id: 'editor.addReviewNote',
    title: 'Add Review Note',
    group: 'Editors',
    scope: 'editor',
    searchKeywords: ['shortcut', 'editor', 'markdown', 'note', 'comment', 'annotation', 'review'],
    // Why: Ctrl+Alt+letter is AltGr text input on Windows/Linux, so an editor default must not reserve chars like Polish `ń`.
    defaultBindings: platformBindings(['Mod+Shift+A'])
  },
  {
    id: 'sourceControl.sendReviewNotes',
    title: 'Send Review Notes to Agent',
    group: 'Global',
    scope: 'global',
    // Global capture also fires in editors; include editor collisions such as Add Review Note in Settings warnings.
    conflictGroup: 'editor',
    searchKeywords: [
      'shortcut',
      'source control',
      'diff',
      'notes',
      'send',
      'agent',
      'review',
      'annotate'
    ],
    // Why: unbound by default so it never collides with existing chords; users opt in via Settings.
    defaultBindings: platformBindings([])
  },
  {
    id: 'fileExplorer.undo',
    title: 'Undo file operation',
    group: 'File Explorer',
    scope: 'fileExplorer',
    searchKeywords: ['shortcut', 'file explorer', 'undo'],
    defaultBindings: platformBindings(['Mod+Z'])
  },
  {
    id: 'fileExplorer.redo',
    title: 'Redo file operation',
    group: 'File Explorer',
    scope: 'fileExplorer',
    searchKeywords: ['shortcut', 'file explorer', 'redo'],
    defaultBindings: {
      darwin: ['Mod+Shift+Z'],
      linux: ['Mod+Shift+Z', 'Ctrl+Y'],
      win32: ['Mod+Shift+Z', 'Ctrl+Y']
    }
  },
  {
    id: 'fileExplorer.copyPath',
    title: 'Copy file path',
    group: 'File Explorer',
    scope: 'fileExplorer',
    searchKeywords: ['shortcut', 'file explorer', 'copy', 'path'],
    defaultBindings: {
      darwin: ['Mod+Alt+C'],
      linux: ['Alt+Shift+C'],
      win32: ['Alt+Shift+C']
    }
  },
  {
    id: 'fileExplorer.copyRelativePath',
    title: 'Copy relative file path',
    group: 'File Explorer',
    scope: 'fileExplorer',
    searchKeywords: ['shortcut', 'file explorer', 'copy', 'relative', 'path'],
    defaultBindings: platformBindings(['Mod+Alt+Shift+C'])
  },
  {
    id: 'fileExplorer.delete',
    title: 'Delete file',
    group: 'File Explorer',
    scope: 'fileExplorer',
    searchKeywords: ['shortcut', 'file explorer', 'delete', 'remove', 'trash'],
    defaultBindings: {
      darwin: ['Mod+Backspace', 'Delete'],
      linux: ['Delete'],
      win32: ['Delete']
    },
    allowBareKeybindings: true
  },
  {
    id: 'fileExplorer.toggleDotfiles',
    title: 'Toggle dotfiles',
    group: 'File Explorer',
    scope: 'fileExplorer',
    searchKeywords: [
      'shortcut',
      'file explorer',
      'dotfiles',
      'hidden',
      'hidden files',
      'show',
      'hide',
      'toggle',
      'dot'
    ],
    // Why: matches macOS Finder (⌘⇧.); Linux Ctrl+H collides with browser.showHistory, and Windows Explorer has no built-in shortcut.
    defaultBindings: platformBindings(['Mod+Shift+Period'])
  },
  {
    id: 'settings.search',
    title: 'Search Settings',
    group: 'Settings',
    scope: 'settings',
    searchKeywords: ['shortcut', 'settings', 'search', 'find'],
    defaultBindings: platformBindings(['Mod+F'])
  },
  {
    id: 'page.search',
    title: 'Search this page',
    group: 'Global',
    scope: 'global',
    searchKeywords: ['shortcut', 'search', 'find', 'filter', 'tasks', 'skills', 'automations'],
    defaultBindings: platformBindings(['Mod+F'])
  },
  {
    id: 'terminal.copySelection',
    title: 'Copy terminal selection',
    group: 'Terminal Panes',
    scope: 'terminal',
    searchKeywords: ['shortcut', 'terminal', 'copy', 'selection'],
    defaultBindings: {
      darwin: ['Mod+C'],
      linux: ['Ctrl+Shift+C', 'Ctrl+C'],
      win32: ['Ctrl+Shift+C', 'Ctrl+C']
    }
  },
  {
    id: 'terminal.selectAll',
    title: 'Select all terminal text',
    group: 'Terminal Panes',
    scope: 'terminal',
    searchKeywords: ['shortcut', 'terminal', 'select', 'all'],
    defaultBindings: {
      darwin: ['Mod+A'],
      linux: ['Ctrl+Shift+A'],
      win32: ['Ctrl+Shift+A']
    }
  },
  {
    id: 'terminal.paste',
    title: 'Paste into terminal',
    group: 'Terminal Panes',
    scope: 'terminal',
    searchKeywords: ['shortcut', 'terminal', 'paste', 'clipboard'],
    defaultBindings: {
      darwin: ['Mod+V'],
      linux: ['Ctrl+V', 'Ctrl+Shift+V', 'Shift+Insert'],
      win32: ['Ctrl+V', 'Ctrl+Shift+V', 'Shift+Insert']
    }
  },
  {
    id: 'terminal.search',
    title: 'Search active pane',
    group: 'Terminal Panes',
    scope: 'terminal',
    searchKeywords: ['shortcut', 'terminal', 'search', 'find'],
    defaultBindings: platformBindings(['Mod+F']),
    allowInTerminal: 'non-default-chords'
  },
  {
    id: 'terminal.clear',
    title: 'Clear active pane',
    group: 'Terminal Panes',
    scope: 'terminal',
    searchKeywords: ['shortcut', 'pane', 'clear'],
    defaultBindings: platformBindings([])
  },
  {
    id: 'terminal.focusNextPane',
    title: 'Focus next pane',
    group: 'Terminal Panes',
    scope: 'terminal',
    searchKeywords: ['shortcut', 'pane', 'focus', 'next'],
    defaultBindings: platformBindings(['Mod+BracketRight'])
  }
]
