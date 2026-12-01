import { readFileSync } from 'node:fs'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { botItemReference, rewriteItemLinks, type ItemLinkTreeNode } from './bot-item-references'

// The connector runs the same corpus against its copy (cloud item-links.test.ts).
const corpus = z
  .object({
    cases: z.array(
      z.object({ name: z.string(), text: z.string(), linked: z.string(), words: z.string() })
    )
  })
  .parse(
    JSON.parse(
      readFileSync(
        new URL(
          '../../../cloud/packages/connector-contract/src/test-fixtures/item-links.json',
          import.meta.url
        ),
        'utf8'
      )
    )
  )

const parse = (text: string): ItemLinkTreeNode =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an mdast Root has the fields ItemLinkTreeNode reads.
  unified().use(remarkParse).parse(text) as unknown as ItemLinkTreeNode

describe('item links in Markdown', () => {
  it.each(corpus.cases)('$name', ({ text, linked, words }) => {
    expect(
      rewriteItemLinks(text, parse(text), (number) => ({ url: `https://o.test/${number}` }))
    ).toBe(linked)
    expect(rewriteItemLinks(text, parse(text), () => ({ words: true }))).toBe(words)
    expect(rewriteItemLinks(text, parse(text), () => ({ keep: true }))).toBe(text)
  })

  it('writes an item title on one line, as a link the rewrite reads', () => {
    const written = botItemReference('Header [copy]\nis  unclear', 737)
    expect(written).toBe('[Header (copy) is unclear](item:737)')
    expect(rewriteItemLinks(written, parse(written), () => ({ words: true }))).toBe(
      'Header (copy) is unclear'
    )
  })
})
