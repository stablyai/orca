import { expect, it } from 'vitest'
import { arrangeByFolders, botFolderMirrorOf, normalizeBotFolderMirror } from './bot-folder-mirror'

it('places every row once in phone order despite stale or conflicting folder claims', () => {
  const mirror = normalizeBotFolderMirror({
    folders: [
      null,
      { id: 'x', name: ' ', keys: ['local/e'] },
      { id: 'b', name: 'Research', folded: true, keys: ['local/b', 'local/a', 'local/gone', 4] },
      { id: 'b', name: 'Duplicate', keys: ['local/e'] },
      { id: 'bad', name: 'Broken', keys: 'local/e' },
      { id: 'empty', name: 'Empty', keys: [] },
      { id: 'a', name: 'Work', keys: ['local/a', 'runtime:other/c', 'shared', 'local/d'] }
    ]
  })
  const rows = [
    'local/d',
    'local/e',
    'local/a',
    'shared',
    'local/c',
    'local/b',
    'runtime:other/c',
    'local/f'
  ]
  expect(arrangeByFolders(rows, mirror, (row) => (row === 'shared' ? null : row))).toEqual({
    loose: ['local/e', 'shared', 'local/c', 'local/f'],
    folders: [
      { id: 'b', name: 'Research', folded: true, rows: ['local/a', 'local/b'] },
      { id: 'a', name: 'Work', folded: false, rows: ['local/d', 'runtime:other/c'] }
    ]
  })
  const layout = {
    folders: [{ id: 'a', name: 'Work', folded: false, keys: ['local/d'], icon: 'folder' }],
    loose: ['local/e']
  }
  const sent = botFolderMirrorOf(layout)
  expect(sent).toEqual({ folders: [{ id: 'a', name: 'Work', folded: false, keys: ['local/d'] }] })
  expect(normalizeBotFolderMirror(sent)).toEqual(sent)
})
