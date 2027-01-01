import { describe, expect, it } from 'vitest'
import { markdownDocumentsFromRelativePaths } from './markdown-document-paths'

describe('markdownDocumentsFromRelativePaths', () => {
  it('orders numbered documents numerically, like the File Explorer', () => {
    const documents = markdownDocumentsFromRelativePaths('/repo', [
      'docs/10-appendix.md',
      'docs/2-setup.md',
      'docs/1-intro.md'
    ])

    expect(documents.map((document) => document.relativePath)).toEqual([
      'docs/1-intro.md',
      'docs/2-setup.md',
      'docs/10-appendix.md'
    ])
  })
})
