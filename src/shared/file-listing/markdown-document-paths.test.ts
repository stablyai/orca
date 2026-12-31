import { describe, expect, it } from 'vitest'
import { markdownDocumentsFromRelativePaths } from './markdown-document-paths'

describe('markdownDocumentsFromRelativePaths', () => {
  // Turkish hosts pair I with ı and İ with i, so a default-locale sort orders these names differently
  // than English hosts; the listing must not reorder when the host OS language changes.
  it('orders Turkish-i names like the pinned en collator regardless of the host locale', () => {
    const documents = markdownDocumentsFromRelativePaths('/root', [
      'notes/ı.md',
      'notes/i.md',
      'notes/İ.md',
      'notes/I.md'
    ])
    expect(documents.map((document) => document.relativePath)).toEqual(
      ['notes/i.md', 'notes/I.md', 'notes/İ.md', 'notes/ı.md'].sort((a, b) =>
        a.localeCompare(b, 'en')
      )
    )
  })
})
