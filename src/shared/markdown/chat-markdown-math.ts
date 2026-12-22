/// <reference types="remark-parse" />

import type { Root } from 'mdast'
import type { Processor } from 'unified'
import type { VFile } from 'vfile'
import {
  createChatMathMicromarkExtension,
  createSingleDollarMathMicromarkExtension
} from './chat-markdown-math-micromark'
import { chatMathFromMarkdown, transformChatMath } from './chat-markdown-math-nodes'

/** Chat's `$…$` rule for remark-math run with `singleDollarTextMath: false`, which keeps `$$`. */
export function remarkSingleDollarMath(this: Processor): void {
  ;(this.data().micromarkExtensions ??= []).push(createSingleDollarMathMicromarkExtension())
}

/** Chat grammar consumes original source; the splitter and renderer share these constructs. */
export function remarkChatMath(this: Processor): (tree: Root, file: VFile) => void {
  const data = this.data()
  ;(data.micromarkExtensions ??= []).push(createChatMathMicromarkExtension())
  ;(data.fromMarkdownExtensions ??= []).push(chatMathFromMarkdown)
  return transformChatMath
}
