import { expect, it } from 'vitest'
import { artifactCandidate, changedArtifacts, withArtifacts } from './native-chat-artifacts'
import { nativeChatTurnDiffs } from './native-chat-turn-diffs'

it('replaces a matching tool patch without counting binary content as text', () => {
  const diff = nativeChatTurnDiffs(
    [
      {
        id: 'a',
        role: 'assistant',
        timestamp: 1,
        source: 'transcript',
        blocks: [
          {
            type: 'tool-call',
            name: 'Write',
            state: 'completed',
            input: { path: 'plot.png', content: 'encoded' }
          }
        ]
      }
    ],
    ['t']
  ).get('t')
  expect(diff?.added).toBe(1)
  const before = new Map([
    ['plot.png', { size: 4, mtime: 1 }],
    ['old.pdf', { size: 10, mtime: 2 }]
  ])
  const after = new Map(before)
    .set('plot.png', { size: 4, mtime: 2 })
    .set('huge.zip', { size: 30000000, mtime: 2 })
  const merged = withArtifacts(diff, changedArtifacts(before, after), (path) => path)
  expect(merged).toMatchObject({
    added: 0,
    removed: 0,
    files: [{ contentKind: 'bytes', path: 'plot.png', size: 4, edits: [], target: null }]
  })
})
it('rejects unsafe or excluded paths before metadata reads', () => {
  expect(
    [
      '../a.pdf',
      'dir/../a.png',
      '/a.png',
      'C:/a.png',
      'node_modules/a.jpg',
      '.git/a.zip',
      'a.txt',
      'docs/a.DOCX'
    ].filter(artifactCandidate)
  ).toEqual(['docs/a.DOCX'])
})
