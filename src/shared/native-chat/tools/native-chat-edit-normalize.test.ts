import { structuredPatch } from 'diff'
import { describe, expect, it } from 'vitest'
import { editFilesFromToolPair } from './native-chat-edit-normalize'

describe('editFilesFromToolPair', () => {
  it('keeps the no-newline marker out of structuredPatch rows and line numbers', () => {
    // Claude Code builds `structuredPatch` with jsdiff, which inserts `\ No newline at end of file` rows.
    const { hunks } = structuredPatch(
      'README',
      'README',
      '1\n2\n3\na\nb',
      '1\n2\n3\na\nc\nd',
      '',
      ''
    )
    expect(hunks[0]?.lines).toContain('\\ No newline at end of file')
    const files = editFilesFromToolPair({
      name: 'Edit',
      input: { file_path: '/repo/README', old_string: 'b', new_string: 'c\nd' },
      result: { output: 'ok', editPatch: { filePath: '/repo/README', hunks } }
    })
    const rows = files?.[0]?.lines
      .filter((line) => line.kind !== 'gap')
      .map(({ kind, text, oldLineNumber, newLineNumber }) => [
        kind,
        text,
        oldLineNumber,
        newLineNumber
      ])
    expect(rows).toEqual([
      ['context', '1', 1, 1],
      ['context', '2', 2, 2],
      ['context', '3', 3, 3],
      ['context', 'a', 4, 4],
      ['del', 'b', 5, null],
      ['add', 'c', null, 5],
      ['add', 'd', null, 6]
    ])
  })
})
