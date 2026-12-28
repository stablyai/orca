import { expect, it } from 'vitest'
import {
  arrangeByFolders,
  botFolderHandoffKeys,
  botFolderMirrorOf,
  normalizeBotFolderMirror
} from './bot-folder-mirror'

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
      { id: 'b', name: 'Research', folded: true, rows: ['local/a', 'local/b'], children: [] },
      { id: 'a', name: 'Work', folded: false, rows: ['local/d', 'runtime:other/c'], children: [] }
    ]
  })
})

const picture = { type: 'image', source: 'upload', src: 'data:image/png;base64,AAAA' } as const
const folder = (id: string, name: string, icon?: unknown, color?: string) => ({
  id,
  name,
  folded: false,
  keys: [`local/${id}`],
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the writer must also survive malformed stored icons.
  icon: icon as never,
  color
})

it("sends glyph, emoji, letters and colour, and turns a picture into its name's letters", () => {
  const sent = botFolderMirrorOf({
    folders: [
      folder('a', 'Work', 'Flask', '#ABC'),
      folder('b', 'Fun', { type: 'emoji', emoji: '🎉' }),
      folder('c', 'Mine', { type: 'letters', text: 'ab' }, '#123456'),
      folder('d', 'Design Team', picture),
      folder('e', 'デザイン', picture),
      folder('f', '🎉 !!', picture)
    ]
  })
  expect(sent.folders.map(({ name, icon, color }) => [name, icon, color])).toEqual([
    ['Work', { type: 'lucide', name: 'Flask' }, '#aabbcc'],
    ['Fun', { type: 'emoji', emoji: '🎉' }, undefined],
    ['Mine', { type: 'letters', text: 'ab' }, '#123456'],
    ['Design Team', { type: 'letters', text: 'DE' }, undefined],
    ['デザイン', { type: 'letters', text: 'デザ' }, undefined],
    ['🎉 !!', undefined, undefined]
  ])
  expect(JSON.stringify(sent)).not.toContain('data:')
  // Host, phone and saved copy read it the same way.
  expect(normalizeBotFolderMirror(JSON.parse(JSON.stringify(sent)))).toEqual(sent)
})

it('drops a picture or a bad field from a copy it reads, and keeps the folder', () => {
  const read = normalizeBotFolderMirror({
    folders: [
      folder('a', 'Picture', picture),
      folder('b', 'Long', { type: 'emoji', emoji: 'x'.repeat(100_000) }, `#${'1'.repeat(100_000)}`),
      folder('c', 'Glyph', 'N'.repeat(41), 'blue'),
      folder('d', 'Wrong', { type: 'letters', text: 7 }, 'red'),
      folder('e', 'Odd', 'constructor', '#fff')
    ]
  })
  expect(read.folders.map(({ name, icon, color }) => [name, icon, color])).toEqual([
    ['Picture', undefined, undefined],
    ['Long', undefined, undefined],
    ['Glyph', undefined, undefined],
    ['Wrong', undefined, undefined],
    ['Odd', { type: 'lucide', name: 'constructor' }, '#ffffff']
  ])
  expect(read.folders.every((entry) => entry.keys.length === 1)).toBe(true)
})

it('keeps ancestry and saved folds on the phone while a desktop handoff is pending', () => {
  const sent = botFolderMirrorOf({
    folders: [
      { id: 'root', name: 'Root', folded: true, keys: ['folder:work', 'folder:missing'] },
      { id: 'work', name: 'Work', folded: false, keys: ['folder:root', 'local/group'] }
    ]
  })
  sent.folders[0]!.handoffFolded = false
  sent.folders[1]!.handoffFolded = true
  expect(botFolderHandoffKeys(sent)).toEqual(['bot-folder:work'])
  const restored = normalizeBotFolderMirror(JSON.parse(JSON.stringify(sent)))
  expect(botFolderHandoffKeys(restored)).toEqual(['bot-folder:root'])
  expect(restored.folders.map(({ keys, childFolderIds }) => [keys, childFolderIds])).toEqual([
    [[], ['work']],
    [['local/group'], undefined]
  ])
  expect(arrangeByFolders(['local/group', 'local/loose'], restored, (row) => row)).toEqual({
    loose: ['local/loose'],
    folders: [
      {
        id: 'root',
        name: 'Root',
        folded: true,
        rows: [],
        children: [{ id: 'work', name: 'Work', folded: false, rows: ['local/group'], children: [] }]
      }
    ]
  })
})

it('preserves the full direct membership budget alongside bounded folder links', () => {
  const keys = Array.from({ length: 2000 }, (_, index) => `local/${index}`)
  const sent = botFolderMirrorOf({
    folders: [
      {
        id: 'root',
        name: 'Root',
        folded: false,
        keys: ['folder:work', 'folder:work', 'folder:missing', ...keys.slice(0, 1000)]
      },
      {
        id: 'work',
        name: 'Work',
        folded: false,
        keys: ['folder:root', 'local/0', ...keys.slice(1000), 'local/overflow']
      }
    ]
  })
  const restored = normalizeBotFolderMirror(JSON.parse(JSON.stringify(sent)))
  const { folders, loose } = arrangeByFolders([...keys, 'local/overflow'], restored, (key) => key)

  expect(folders[0]?.rows).toEqual(keys.slice(0, 1000))
  expect(folders[0]?.children.map(({ id, rows }) => [id, rows])).toEqual([
    ['work', keys.slice(1000)]
  ])
  expect(loose).toEqual(['local/overflow'])
  expect(
    restored.folders.map(({ id, keys, childFolderIds }) => [id, keys.length, childFolderIds])
  ).toEqual([
    ['root', 1000, ['work']],
    ['work', 1000, undefined]
  ])
  expect(restored).toEqual(sent)
})
