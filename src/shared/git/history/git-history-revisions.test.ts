import { describe, expect, it } from 'vitest'
import { loadGitHistoryRefs } from './git-history-revisions'
import type { GitHistoryExecutor } from './git-history-types'

const COMMIT_OID = '0123456789abcdef0123456789abcdef01234567'

const REF_NAMES = [
  'refs/heads/main',
  'refs/heads/cafe',
  'refs/heads/caf\u00e9',
  'refs/heads/cafe\u0301-nfd',
  'refs/tags/v1-cafe\u0301',
  'refs/heads/\u01f0-composed',
  'refs/heads/J\u030c-decomposed'
] as const

const createRefListExecutor = (refNames: readonly string[]): GitHistoryExecutor => {
  const stdout = refNames
    .map((name) => [COMMIT_OID, 'commit', '', '', '', name, ''].join('\0'))
    .join('\0\n')
  return async () => ({ stdout: `${stdout}\0\n` })
}

describe('loadGitHistoryRefs query matching', () => {
  it.each([
    {
      label: 'NFC query matches NFD branch and tag names',
      query: 'caf\u00e9',
      expected: ['refs/heads/caf\u00e9', 'refs/heads/cafe\u0301-nfd', 'refs/tags/v1-cafe\u0301']
    },
    {
      label: 'NFD query matches NFC branch name',
      query: 'cafe\u0301',
      expected: ['refs/heads/caf\u00e9', 'refs/heads/cafe\u0301-nfd', 'refs/tags/v1-cafe\u0301']
    },
    {
      label: 'uppercase decomposed query matches NFC and NFD refs',
      query: 'CAFE\u0301',
      expected: ['refs/heads/caf\u00e9', 'refs/heads/cafe\u0301-nfd', 'refs/tags/v1-cafe\u0301']
    },
    {
      label: 'composes after lowercasing so J + combining caron matches composed j-caron',
      query: 'J\u030c',
      expected: ['refs/heads/\u01f0-composed', 'refs/heads/J\u030c-decomposed']
    },
    {
      label: 'ASCII query still matches plain and decomposed refs',
      query: 'cafe',
      expected: ['refs/heads/cafe', 'refs/heads/cafe\u0301-nfd', 'refs/tags/v1-cafe\u0301']
    },
    {
      label: 'empty query returns all refs',
      query: '',
      expected: [...REF_NAMES]
    },
    {
      label: 'undefined query returns all refs',
      query: undefined,
      expected: [...REF_NAMES]
    },
    {
      label: 'negative control: non-matching query returns no refs',
      query: 'caf\u00e9-missing',
      expected: []
    },
    {
      label: 'negative control: whitespace-only query returns no refs',
      query: '   ',
      expected: []
    }
  ])('$label', async ({ query, expected }) => {
    const refs = await loadGitHistoryRefs(createRefListExecutor(REF_NAMES), '/repo', query)
    expect(refs.map((ref) => ref.id)).toEqual(expected)
  })
})
