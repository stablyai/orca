import { gfmFromMarkdown, gfmToMarkdown } from 'mdast-util-gfm'
import { gfm } from 'micromark-extension-gfm'
import type { Data, PluggableList, Processor } from 'unified'
import { escapedTableCodeFromMarkdown } from '#shared/markdown/escaped-table-code'
import { remarkCjkEmphasis } from './markdown/remark-cjk-emphasis'
import { remarkAutolinkLiteralProseBoundary } from './remark-autolink-literal-prose-boundary'

let singleTildeSyntax: ReturnType<typeof gfm> | undefined
let doubleTildeSyntax: ReturnType<typeof gfm> | undefined

// Reuse GFM's tokenizer rules. Each processor keeps its own extension lists and writer state.
export function remarkCommentGfm(this: Processor, options?: { singleTilde: boolean }): void {
  const syntax =
    options?.singleTilde === false
      ? (doubleTildeSyntax ??= gfm({ singleTilde: false }))
      : (singleTildeSyntax ??= gfm())
  const data: Data & { toMarkdownExtensions?: ReturnType<typeof gfmToMarkdown>[] } = this.data()
  ;(data.micromarkExtensions ??= []).push(syntax)
  ;(data.fromMarkdownExtensions ??= []).push(gfmFromMarkdown(), escapedTableCodeFromMarkdown)
  ;(data.toMarkdownExtensions ??= []).push(gfmToMarkdown())
}

export const commentMarkdownParsePlugins = [
  remarkCommentGfm,
  remarkCjkEmphasis,
  remarkAutolinkLiteralProseBoundary
] satisfies PluggableList
