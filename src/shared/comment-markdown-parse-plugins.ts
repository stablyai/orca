import { gfmFromMarkdown, gfmToMarkdown } from 'mdast-util-gfm'
import { gfm } from 'micromark-extension-gfm'
import type { Data, PluggableList, Processor } from 'unified'
import { remarkCjkEmphasis } from './markdown/remark-cjk-emphasis'
import { remarkSpacedFileDestinations } from './markdown/remark-spaced-file-destinations'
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
  ;(data.fromMarkdownExtensions ??= []).push(gfmFromMarkdown())
  ;(data.toMarkdownExtensions ??= []).push(gfmToMarkdown())
}

export const commentMarkdownParsePlugins = [
  remarkCommentGfm,
  remarkCjkEmphasis,
  remarkSpacedFileDestinations,
  remarkAutolinkLiteralProseBoundary
] satisfies PluggableList
