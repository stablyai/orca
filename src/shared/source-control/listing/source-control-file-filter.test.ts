import { describe, expect, it } from 'vitest'
import {
  SOURCE_CONTROL_FILE_FILTER_QUERY_MAX_BYTES,
  createSourceControlFileFilterState,
  filterSourceControlPathEntries,
  matchesSourceControlFileFilter,
  splitSourceControlFilterPatterns
} from './source-control-file-filter'
import {
  buildSourceControlTree,
  compactSourceControlTree,
  flattenSourceControlTree
} from './source-control-tree'

function filterPaths(
  paths: readonly string[],
  input: Parameters<typeof createSourceControlFileFilterState>[0]
): string[] {
  const filter = createSourceControlFileFilterState(input)
  return filterSourceControlPathEntries(
    paths.map((path) => ({ path })),
    filter
  ).map((entry) => entry.path)
}

describe('splitSourceControlFilterPatterns', () => {
  it('splits comma- and newline-separated patterns while trimming whitespace and skipping empties', () => {
    expect(
      splitSourceControlFilterPatterns('  **/generated/** , , **test.go ,\n mock** ,  **/mock/**  ')
    ).toEqual(['**/generated/**', '**test.go', 'mock**', '**/mock/**'])
  })

  it('preserves commas inside braces, character classes, and escaped commas', () => {
    expect(splitSourceControlFilterPatterns('src/**/*.{ts,tsx}, file[a,b].go, a\\,b.txt')).toEqual([
      'src/**/*.{ts,tsx}',
      'file[a,b].go',
      'a\\,b.txt'
    ])
  })
})

describe('source-control-file-filter required glob patterns', () => {
  it('matches **/generated/** at repo root and arbitrary nested directories without false positives', () => {
    const paths = [
      'generated/foo.go',
      'generated/sub/bar.go',
      'a/b/generated/c/d.go',
      'my_generated/foo.go',
      'generated2/foo.go',
      'src/generated_helper.go',
      'src/generated'
    ]
    expect(filterPaths(paths, '**/generated/**')).toEqual([
      'generated/foo.go',
      'generated/sub/bar.go',
      'a/b/generated/c/d.go'
    ])
  })

  it('matches **test.go at root and nested directories while enforcing suffix boundary', () => {
    const paths = [
      'test.go',
      'foo_test.go',
      'pkg/a/b_test.go',
      'pkg/test.go',
      'pkg/test.go.bak',
      'pkg/testing.go',
      'pkg/foo_test.ts'
    ]
    expect(filterPaths(paths, '**test.go')).toEqual([
      'test.go',
      'foo_test.go',
      'pkg/a/b_test.go',
      'pkg/test.go'
    ])
  })

  it('matches mock** at root paths and nested filename prefixes while respecting prefix boundaries', () => {
    const paths = [
      'mock_foo.go',
      'mock.go',
      'mock/a.go',
      'mock/sub/b.go',
      'pkg/mock_foo.go',
      'pkg/service/mock_client.go',
      'unmock_foo.go',
      'pkg/my_mock_foo.go',
      'pkg/mock/a.go'
    ]
    expect(filterPaths(paths, 'mock**')).toEqual([
      'mock_foo.go',
      'mock.go',
      'mock/a.go',
      'mock/sub/b.go',
      'pkg/mock_foo.go',
      'pkg/service/mock_client.go'
    ])
    // Root-anchored `/mock**` or `./mock**` matches only paths starting at repo root.
    expect(filterPaths(paths, '/mock**')).toEqual([
      'mock_foo.go',
      'mock.go',
      'mock/a.go',
      'mock/sub/b.go'
    ])
    expect(filterPaths(paths, './mock**')).toEqual([
      'mock_foo.go',
      'mock.go',
      'mock/a.go',
      'mock/sub/b.go'
    ])
  })

  it('matches **/mock/** at root and nested mock directories without matching sibling names', () => {
    const paths = [
      'mock/a.go',
      'mock/sub/b.go',
      'pkg/mock/a.go',
      'pkg/mock/sub/b.go',
      'pkg/mock_a.go',
      'pkg/unmock/a.go',
      'pkg/mock2/a.go'
    ]
    expect(filterPaths(paths, '**/mock/**')).toEqual([
      'mock/a.go',
      'mock/sub/b.go',
      'pkg/mock/a.go',
      'pkg/mock/sub/b.go'
    ])
  })

  it('hides all generated, test, and mock files with comma-separated exclude rules', () => {
    const paths = [
      'generated/service/types.go',
      'rpc/idl/generated/v1/client.go',
      'handler_test.go',
      'internal/service/orders_test.go',
      'mock_store.go',
      'mock/repo.go',
      'internal/service/mock_client.go',
      'internal/mock/sub/fake.go',
      'internal/service/orders.go',
      'cmd/server/main.go'
    ]
    const rules = '**/generated/**,**test.go,mock**,**/mock/**'

    expect(filterPaths(paths, { query: '', excludePattern: rules, excludeEnabled: true })).toEqual([
      'internal/service/orders.go',
      'cmd/server/main.go'
    ])
    expect(filterPaths(paths, { query: rules, mode: 'exclude' })).toEqual([
      'internal/service/orders.go',
      'cmd/server/main.go'
    ])
  })
})

describe('source-control-file-filter modes, negation, and normalization', () => {
  it('supports inline ! negation in include mode both standalone and combined with positive rules', () => {
    const paths = [
      'pkg/orders.go',
      'pkg/orders_test.go',
      'pkg/generated/model.go',
      'docs/readme.md'
    ]
    expect(filterPaths(paths, '!**/generated/**, !**test.go')).toEqual([
      'pkg/orders.go',
      'docs/readme.md'
    ])
    expect(filterPaths(paths, '*.go, !**test.go, !**/generated/**')).toEqual(['pkg/orders.go'])
  })

  it('supports ! re-include exceptions inside exclude rules and pausing persistent excludes', () => {
    const paths = ['pkg/a_test.go', 'pkg/important_test.go', 'pkg/main.go']
    expect(
      filterPaths(paths, {
        query: '',
        excludePattern: '**test.go, !important_test.go',
        excludeEnabled: true
      })
    ).toEqual(['pkg/important_test.go', 'pkg/main.go'])

    expect(
      filterPaths(paths, {
        query: '',
        excludePattern: '**test.go',
        excludeEnabled: false
      })
    ).toEqual(paths)
  })

  it('combines persistent exclude rules with an active include search query', () => {
    const paths = [
      'pkg/orders/handler.go',
      'pkg/orders/handler_test.go',
      'pkg/orders/generated/handler.go',
      'pkg/billing/handler.go'
    ]
    expect(
      filterPaths(paths, {
        query: 'orders',
        excludePattern: '**/generated/**, **test.go',
        excludeEnabled: true
      })
    ).toEqual(['pkg/orders/handler.go'])
  })

  it('normalizes case, Windows path separators, trailing directory slashes, braces, ?, and char classes', () => {
    expect(filterPaths(['PKG\\Generated\\Model.GO', 'PKG\\Main.GO'], '**\\generated\\**')).toEqual([
      'PKG\\Generated\\Model.GO'
    ])
    expect(filterPaths(['src/App.tsx', 'src/App.ts', 'src/App.css'], '*.{ts,tsx}')).toEqual([
      'src/App.tsx',
      'src/App.ts'
    ])
    expect(filterPaths(['a1.go', 'a2.go', 'ab.go', 'a12.go'], 'a[0-9].go')).toEqual([
      'a1.go',
      'a2.go'
    ])
    expect(filterPaths(['a1.go', 'ab.go', 'a/b.go'], 'a?.go')).toEqual(['a1.go', 'ab.go'])
    expect(filterPaths(['a/b', 'a/x/y/b', 'a/xb'], 'a/**/b')).toEqual(['a/b', 'a/x/y/b'])
    expect(
      filterPaths(['generated/a.go', 'pkg/generated/b.go', 'generated.go'], 'generated/')
    ).toEqual(['generated/a.go', 'pkg/generated/b.go'])
    expect(filterPaths(['dist/app.js', 'pkg/dist/app.js'], '/dist/')).toEqual(['dist/app.js'])
  })

  it('preserves Unicode NFD/NFC matching for both plain text and glob rules', () => {
    const entries = ['docs/한글.md'.normalize('NFD'), 'src/Café.ts'.normalize('NFD')]
    expect(filterPaths(entries, '한글')).toEqual([entries[0]])
    expect(filterPaths(entries, '*한글*.md')).toEqual([entries[0]])
    expect(filterPaths(entries, 'café')).toEqual([entries[1]])
    expect(filterPaths(entries, 'cafe')).toEqual([entries[1]])
  })

  it('handles empty, whitespace, bare negation, oversized queries, and pathological wildcards safely', () => {
    const entries = [{ path: 'src/a.ts' }]
    const emptyState = createSourceControlFileFilterState({
      query: '  , ! ,  ',
      excludePattern: ''
    })
    expect(emptyState.isActive).toBe(false)
    expect(filterSourceControlPathEntries(entries, emptyState)).toBe(entries)

    const hugeState = createSourceControlFileFilterState(
      'a'.repeat(SOURCE_CONTROL_FILE_FILTER_QUERY_MAX_BYTES + 1)
    )
    expect(hugeState.tooLarge).toBe(true)
    expect(filterSourceControlPathEntries(entries, hugeState)).toEqual([])

    const adversarial = createSourceControlFileFilterState('**a**a**a**a**a**a**a**b')
    expect(matchesSourceControlFileFilter('a'.repeat(120), adversarial)).toBe(false)
  })
})

describe('tree pruning after filtering', () => {
  it('omits empty directories, compacts remaining folders, and updates directory fileCount', () => {
    const entries = [
      { path: 'generated/v1/types.go' },
      { path: 'pkg/mock/fake.go' },
      { path: 'pkg/service/handler_test.go' },
      { path: 'pkg/service/handler.go' },
      { path: 'pkg/service/sub/helper.go' }
    ]
    const filter = createSourceControlFileFilterState({
      query: '',
      excludePattern: '**/generated/**,**test.go,mock**,**/mock/**',
      excludeEnabled: true
    })
    const filtered = filterSourceControlPathEntries(entries, filter)
    const tree = compactSourceControlTree(buildSourceControlTree('unstaged', filtered))
    const rows = flattenSourceControlTree(tree, new Set())

    expect(
      rows.map(
        (node) =>
          `${node.type}:${node.name}:${node.type === 'directory' ? node.fileCount : node.path}`
      )
    ).toEqual([
      'directory:pkg/service:2',
      'directory:sub:1',
      'file:helper.go:pkg/service/sub/helper.go',
      'file:handler.go:pkg/service/handler.go'
    ])
  })
})
