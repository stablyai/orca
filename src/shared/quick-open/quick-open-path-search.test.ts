import { describe, expect, it } from 'vitest'
import {
  QuickOpenPathRanker,
  getPreparedQuickOpenFiles,
  rankQuickOpenFilesWithTotalCount
} from './quick-open-path-search'

const LIMIT = 3

const listing = [
  'src/main/file-search.ts',
  'src/main/File_Search.test.ts',
  'src/main/filesystem/watcher.ts',
  'src/renderer/QuickOpen.tsx',
  'src/renderer/quick-open/rank.ts',
  'docs/fichier-été.md',
  'docs/fichier-été.md',
  'Docs/README.md',
  'src\\windows\\file_search.ts',
  'packages/a/',
  'zz/other.txt'
]

const keystrokes = [
  '',
  'f',
  'fi',
  'fil',
  'file',
  'file-',
  'file-s',
  'fil',
  'src main',
  'src ma',
  'été',
  'qo',
  'zz'
]

function rankWithPathRanker(
  query: string,
  paths: readonly string[]
): { paths: string[]; totalCount: number } {
  const ranker = new QuickOpenPathRanker(query, LIMIT)
  for (const path of paths) {
    ranker.consider(path)
  }
  return ranker.result()
}

function rankWithPreparedIndex(
  query: string,
  paths: readonly string[]
): { paths: string[]; totalCount: number } {
  const { results, totalCount } = rankQuickOpenFilesWithTotalCount(
    query,
    getPreparedQuickOpenFiles(paths),
    LIMIT
  )
  return { paths: results.map((result) => result.path), totalCount }
}

describe('rankQuickOpenFilesWithTotalCount', () => {
  it('matches the per-path ranker across narrowing and widening keystrokes', () => {
    for (const query of keystrokes) {
      expect(rankWithPreparedIndex(query, listing), query).toEqual(
        rankWithPathRanker(query, listing)
      )
    }
  })

  it('ranks a reloaded listing from its own paths, not the previous listing matches', () => {
    rankWithPreparedIndex('file', listing)
    const reloaded = [
      ...listing.filter((path) => path !== 'src/main/file-search.ts'),
      'zz/file-new.ts'
    ]

    const ranked = rankWithPreparedIndex('file-n', reloaded)

    expect(ranked).toEqual(rankWithPathRanker('file-n', reloaded))
    expect(ranked.paths).toContain('zz/file-new.ts')
    expect(ranked.paths).not.toContain('src/main/file-search.ts')
  })

  it('keeps camel-case boundaries aligned after lowercase recomposes a filename', () => {
    const paths = ['src/J\u030cfooBar.ts']
    expect(rankWithPreparedIndex('ǰfoo-bar', paths).paths).toEqual(paths)
    expect(rankWithPathRanker('ǰfoo-bar', paths).paths).toEqual(paths)
  })

  it('finds a Greek name whose capital sigma precedes the extension, typed with a final sigma', () => {
    const paths = ['docs/ΟΔΗΓΙΕΣ.md', 'src/Sigma.ts']
    for (const query of ['ΟΔΗΓΙΕΣ', 'οδηγιες']) {
      expect(rankWithPreparedIndex(query, paths).paths, query).toEqual(['docs/ΟΔΗΓΙΕΣ.md'])
    }
  })

  it('ranks a ./-prefixed query like the same path without it', () => {
    const paths = ['main.go', 'cmd/server/main.go', 'src/foo.ts', '.github/workflows/ci.yml']
    const cases = [
      ['./main.go', ['main.go', 'cmd/server/main.go']],
      ['.\\src\\foo.ts', ['src/foo.ts']],
      ['././.github/workflows', ['.github/workflows/ci.yml']]
    ] as const
    for (const [query, expected] of cases) {
      expect(rankWithPreparedIndex(query, paths).paths, query).toEqual(expected)
    }
  })

  it('ranks exact filename stems above filenames that only contain the query', () => {
    const paths = [
      'packages/backend/tests/integration/health/test_repository.py',
      'packages/search/src/search_app/chunks/repository.py',
      'packages/backend/src/app_backend/health/repository.py',
      'packages/search/tests/integration/chunks/test_repository.py'
    ]

    const topTwo = rankWithPreparedIndex('repository', paths).paths.slice(0, 2)

    expect(topTwo.sort()).toEqual([
      'packages/backend/src/app_backend/health/repository.py',
      'packages/search/src/search_app/chunks/repository.py'
    ])
  })

  it('ranks filenames that start with the query above filenames that only contain it', () => {
    const paths = [
      'packages/backend/tests/integration/health/test_repository.py',
      'packages/search/src/search_app/chunks/repository.py'
    ]

    expect(rankWithPreparedIndex('repo', paths).paths).toEqual([
      'packages/search/src/search_app/chunks/repository.py',
      'packages/backend/tests/integration/health/test_repository.py'
    ])
  })

  it('ranks an exact filename at least as high as its query.ext sibling', () => {
    const cases = [
      ['index.ts', 'src/index.ts.map', 'src/index.ts'],
      ['package.json', 'package.json.bak', 'package.json'],
      ['foo.test.ts', 'src/foo.test.ts.snap', 'src/foo.test.ts'],
      ['.env.local', '.env.local.example', '.env.local']
    ] as const
    for (const [query, sibling, exact] of cases) {
      expect(rankWithPreparedIndex(query, [sibling, exact]).paths, query).toEqual([exact, sibling])
    }
  })

  it('ranks a separator-equivalent exact stem above a longer literal prefix', () => {
    const cases = [
      ['my-file', 'modules/configuration/my-file-extra.ts', 'src/my_file.ts'],
      ['my_file', 'modules/configuration/my_file_extra.ts', 'src/my-file.ts']
    ] as const
    for (const [query, literalPrefix, equivalentStem] of cases) {
      expect(rankWithPreparedIndex(query, [literalPrefix, equivalentStem]).paths, query).toEqual([
        equivalentStem,
        literalPrefix
      ])
    }
  })

  it('matches a dotfile name after its leading dot', () => {
    expect(
      rankWithPreparedIndex('env', ['envoy.yaml', 'src/environment.ts', '.env']).paths[0]
    ).toBe('.env')
    expect(
      rankWithPreparedIndex('gitignore', ['src/git/gitignore-parser.ts', '.gitignore']).paths
    ).toEqual(['.gitignore', 'src/git/gitignore-parser.ts'])
  })

  it('does not skip a leading separator in a separator-equivalent filename', () => {
    expect(rankWithPreparedIndex('my-file', ['src/_my_file.ts', 'src/my_file.ts']).paths).toEqual([
      'src/my_file.ts',
      'src/_my_file.ts'
    ])
  })

  it('ranks literal separators above substitutes for a separator-only query', () => {
    expect(rankWithPreparedIndex('_', ['a/foo-bar.ts', 'a/foo_bar.ts']).paths).toEqual([
      'a/foo_bar.ts',
      'a/foo-bar.ts'
    ])
    expect(rankWithPreparedIndex('__', ['b/foo--bar.ts', 'c/foo__bar.ts']).paths).toEqual([
      'c/foo__bar.ts',
      'b/foo--bar.ts'
    ])
  })
})
