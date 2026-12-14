import { expect, it } from 'vitest'
import { parsePluginManifest } from '../manifest/plugin-manifest'
import { matchesPluginEditorAction } from './plugin-editor-action-contribution'

const action = { command: 'run.file', icon: 'play', title: 'Run file' } as const

function parse(entry: unknown, read = true) {
  return parsePluginManifest({
    manifestVersion: 2,
    execution: 'trusted-worker',
    name: 'Runner',
    publisher: 'test',
    id: 'runner',
    version: '1.0.0',
    engines: { orca: '>=1.4.301' },
    main: 'main.mjs',
    capabilities: read ? [{ kind: 'workspace:read' }] : [],
    contributes: {
      commands: [
        { id: 'run.file', title: 'Run file' },
        { id: 'alias', title: 'Tasks', action: 'view.tasks' }
      ],
      editorActions: [entry]
    }
  })
}

it('only hands paths to a declared worker command with workspace access', () => {
  expect(parse(action)).toMatchObject({
    ok: true,
    manifest: { contributes: { editorActions: [action] } }
  })
  expect(parse(action, false).ok).toBe(false)
  expect(parse({ ...action, command: 'another.run' }).ok).toBe(false)
  expect(parse({ ...action, command: 'alias' }).ok).toBe(false)
  expect(parse({ ...action, icon: 'data:image/svg+xml,unsafe' }).ok).toBe(false)
  expect(parse({ ...action, extensions: ['../py'] }).ok).toBe(false)
})

it('matches either filter without case sensitivity or requiring a leading dot', () => {
  const filters = { ...action, extensions: ['py', '.test.TS'], languages: ['JavaScript'] }
  expect(matchesPluginEditorAction(filters, { path: 'src/a.PY' })).toBe(true)
  expect(matchesPluginEditorAction(filters, { path: 'a.test.ts' })).toBe(true)
  expect(matchesPluginEditorAction(filters, { path: 'a.jsx', languageId: 'javascript' })).toBe(true)
  expect(matchesPluginEditorAction(filters, { path: 'dir.py/a.ts' })).toBe(false)
  expect(matchesPluginEditorAction(action, { path: 'Makefile' })).toBe(true)
})
