import { structuredPatch } from 'diff'
import { describe, expect, it } from 'vitest'
import { editFilesFromToolPair } from './native-chat-edit-normalize'

const ENVELOPE = '*** Begin Patch\n*** Update File: a.txt\n@@\n-old\n+new\n*** End Patch'
const HEREDOC = `apply_patch <<'EOF'\n${ENVELOPE}\nEOF`
const PATCH_SUCCESS = 'Success. Updated the following files:\nM a.txt\n'
const PATCH_OUTPUT = `Exit code: 0\nWall time: 0 seconds\nOutput:\n${PATCH_SUCCESS}`
const EXEC_PATCH_OUTPUT = `Wall time: 0.0000 seconds\nOutput:\n${PATCH_OUTPUT}`
const EXEC_PROCESS_OUTPUT =
  'Chunk ID: 1\nWall time: 0.0100 seconds\nProcess exited with code 0\nOutput:\n'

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

  it.each([
    [
      'shell bash -lc heredoc',
      'shell',
      { command: ['bash', '-lc', HEREDOC] },
      PATCH_OUTPUT,
      'a.txt'
    ],
    ['shell_command heredoc', 'shell_command', { command: HEREDOC }, PATCH_OUTPUT, 'a.txt'],
    ['exec_command heredoc', 'exec_command', { cmd: HEREDOC }, EXEC_PATCH_OUTPUT, 'a.txt'],
    [
      'exec_command running the apply_patch binary',
      'exec_command',
      { cmd: HEREDOC },
      `${EXEC_PROCESS_OUTPUT}${PATCH_SUCCESS}`,
      'a.txt'
    ],
    [
      'exec_command cd then heredoc',
      'exec_command',
      { cmd: `cd src && apply_patch <<EOF\n${ENVELOPE}\nEOF` },
      EXEC_PATCH_OUTPUT,
      'a.txt'
    ],
    [
      'shell apply_patch argv',
      'shell',
      { command: ['apply_patch', ENVELOPE] },
      PATCH_OUTPUT,
      'a.txt'
    ],
    [
      'shell printf piped into apply_patch',
      'shell',
      { command: ['bash', '-lc', `printf '%s\\n' '${ENVELOPE}' | apply_patch`] },
      PATCH_OUTPUT,
      'a.txt'
    ],
    [
      'cat heredoc',
      'exec_command',
      { cmd: `cat <<'EOF'\n${ENVELOPE}\nEOF` },
      EXEC_PATCH_OUTPUT,
      undefined
    ],
    [
      'cat heredoc whose body mentions apply_patch',
      'exec_command',
      { cmd: `cat <<'EOF'\n${ENVELOPE.replace('+new', '+apply_patch')}\nEOF` },
      EXEC_PATCH_OUTPUT,
      undefined
    ],
    [
      'exec_command process that printed an envelope',
      'exec_command',
      { cmd: `cat > notes.md <<'EOF'\nRun apply_patch:\n${ENVELOPE}\nEOF` },
      EXEC_PROCESS_OUTPUT,
      undefined
    ],
    [
      'shell_command process that printed an envelope',
      'shell_command',
      { command: `cat > notes.md <<'EOF'\nRun apply_patch:\n${ENVELOPE}\nEOF` },
      'Exit code: 0\nWall time: 0 seconds\nOutput:\n',
      undefined
    ]
  ])('apply_patch through Codex shell tools: %s', (_label, name, input, output, path) => {
    const files = editFilesFromToolPair({ name, input, result: { output } })
    expect(files?.[0]?.path).toBe(path)
  })

  it('expands a multi-file Bash edit patch into one card file per path', () => {
    const files = editFilesFromToolPair({
      name: 'Bash',
      input: { command: 'sed -i ...' },
      result: {
        output: 'ok',
        editPatch: {
          hunks: [],
          files: [
            {
              filePath: '/repo/a.ts',
              hunks: [
                {
                  oldStart: 1,
                  oldLines: 1,
                  newStart: 1,
                  newLines: 2,
                  lines: ['-old', '+new', '+more']
                }
              ]
            },
            {
              filePath: '/repo/b.py',
              hunks: [{ oldStart: 5, oldLines: 0, newStart: 5, newLines: 1, lines: ['+added'] }]
            }
          ]
        }
      }
    })
    expect(files?.map((file) => file.path)).toEqual(['/repo/a.ts', '/repo/b.py'])
    expect(files?.[0]).toMatchObject({ added: 2, removed: 1, lineNumbersKnown: true })
    expect(files?.[1]).toMatchObject({ added: 1, removed: 0, lineNumbersKnown: true })
    expect(files?.[1]?.lines.find((line) => line.kind === 'add')?.newLineNumber).toBe(5)
  })

  it('keeps an omission-only Bash patch as a truncated card', () => {
    const files = editFilesFromToolPair({
      name: 'Bash',
      input: { command: 'sed -i ...' },
      result: {
        output: 'ok',
        editPatch: {
          filePath: '/repo/a.ts',
          hunks: [],
          files: [],
          moreFiles: 1
        }
      }
    })
    expect(files?.[0]).toMatchObject({
      path: '/repo/a.ts',
      truncated: true,
      moreFiles: 1
    })
  })
})
