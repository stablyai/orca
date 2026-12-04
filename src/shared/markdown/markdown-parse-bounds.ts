/// <reference types="remark-parse" />

import type { Data, Literal, Nodes } from 'mdast'
import type { Extension as FromMarkdownExtension } from 'mdast-util-from-markdown'
import type {
  Chunk,
  Construct,
  ConstructRecord,
  Event,
  Extension as MicromarkExtension,
  ParseContext,
  Point,
  Token,
  TokenizeContext
} from 'micromark-util-types'
import type { Processor } from 'unified'
import {
  hasGfmTableDelimiterHint,
  wrapContainerConstruct,
  wrapTableConstruct
} from './markdown-block-bounds'
import {
  exceedsInlineParseBounds,
  serializeMicromarkChunks,
  type InlineParseBudget
} from './markdown-inline-budget'

export type { InlineParseBudget }
export type MarkdownBudgetCheckpoint = { offset: number; budget: InlineParseBudget }
export const MARKDOWN_LITERAL_TEXT_CLASS = 'markdown-literal-text'

const INIT_CONSTRUCT_NAME = 'orcaParseBoundsInit'
const DEFAULT_DOCUMENT_CODES = [42, 43, 45, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 62, 91]

type MarkdownLiteralTextNode = Literal & { type: 'markdownLiteralText'; data?: Data }

/* oxlint-disable typescript/consistent-type-definitions -- Declaration merging registers custom parser/mdast nodes. */
declare module 'micromark-util-types' {
  interface TokenTypeMap {
    markdownLiteralText: 'markdownLiteralText'
  }
  interface Token {
    _orcaLiteralValue?: string
  }
  interface ParseContext {
    _orcaBoundsInstalled?: boolean
  }
}
declare module 'mdast' {
  interface RootContentMap {
    markdownLiteralText: MarkdownLiteralTextNode
  }
  interface PhrasingContentMap {
    markdownLiteralText: MarkdownLiteralTextNode
  }
}
/* oxlint-enable typescript/consistent-type-definitions */

type BufferedWrite = { skip: Point | undefined; chunks: Chunk[]; tasklist: boolean }

function installBoundsOnParser(
  parser: ParseContext,
  allowTables: boolean,
  initialBudget: InlineParseBudget | null,
  checkpoints: MarkdownBudgetCheckpoint[] | null
): void {
  if (parser._orcaBoundsInstalled) {
    return
  }
  parser._orcaBoundsInstalled = true

  const openContainers: number[] = []
  const wrappedCache = new WeakMap<Construct, Construct>()
  const wrapOnce = (c: Construct): Construct => {
    let w = wrappedCache.get(c)
    if (!w) {
      wrappedCache.set(c, (w = wrapContainerConstruct(c, openContainers)))
    }
    return w
  }
  for (const key of Object.keys(parser.constructs.document)) {
    const list = parser.constructs.document[key]
    if (Array.isArray(list)) {
      parser.constructs.document[key] = list
        .filter((c) => c.name !== INIT_CONSTRUCT_NAME)
        .map((c) => (c.exit ? wrapOnce(c) : c))
    }
  }
  if (Array.isArray(parser.constructs.flow.null)) {
    parser.constructs.flow.null = allowTables
      ? parser.constructs.flow.null.map((c) => (c.name === 'table' ? wrapTableConstruct(c) : c))
      : parser.constructs.flow.null.filter((c) => c.name !== 'table')
  }
  const origText = parser.text
  const full = parser.constructs.text
  const plain: ConstructRecord = { '-5': full['-5'], '-4': full['-4'], '-3': full['-3'] }
  const budget: InlineParseBudget = {
    delims: initialBudget?.delims ?? 0,
    excessWork: initialBudget?.excessWork ?? 0
  }

  parser.text = (from) => {
    const events: Event[] = []
    const writes: BufferedWrite[] = []
    let pendingSkip: Point | undefined
    const wrapper: TokenizeContext = {
      code: null,
      previous: null,
      parser,
      events,
      _contentTypeTextTrailing: false,
      _gfmTasklistFirstContentOfListItem: false,
      now: () => ({
        line: from?.line ?? 1,
        column: from?.column ?? 1,
        offset: from?.offset ?? 0,
        _index: 0,
        _bufferIndex: -1
      }),
      sliceSerialize: () => '',
      sliceStream: () => [],
      defineSkip: (value: Point) => ((pendingSkip = value), undefined),
      write(chunks: Chunk[]): Event[] {
        const trailing = Boolean(wrapper._contentTypeTextTrailing)
        writes.push({
          skip: pendingSkip,
          chunks,
          tasklist: Boolean(wrapper._gfmTasklistFirstContentOfListItem)
        })
        pendingSkip = undefined
        if (chunks.at(-1) !== null) {
          return events
        }
        const text = serializeMicromarkChunks(writes)
        const literal = exceedsInlineParseBounds(text, budget)
        if (literal) {
          parser.constructs.text = plain
        }
        let tokenizer: TokenizeContext
        try {
          tokenizer = origText(from)
          tokenizer._contentTypeTextTrailing = trailing
          for (const entry of writes) {
            if (entry.skip) {
              tokenizer.defineSkip(entry.skip)
            }
            tokenizer._gfmTasklistFirstContentOfListItem =
              !literal && entry.tasklist ? true : undefined
            tokenizer.write(entry.chunks)
            tokenizer._gfmTasklistFirstContentOfListItem = undefined
          }
        } finally {
          parser.constructs.text = full
        }
        const first = tokenizer.events[0]
        const last = tokenizer.events.at(-1)
        if (checkpoints && last) {
          checkpoints.push({ offset: last[1].end.offset, budget: { ...budget } })
        }
        const tok: Token | undefined =
          literal && first && last
            ? {
                type: 'markdownLiteralText',
                start: first[1].start,
                end: last[1].end,
                _orcaLiteralValue: text
              }
            : undefined
        if (tok && first) {
          events.push(['enter', tok, first[2]])
        }
        for (const event of tokenizer.events) {
          events.push(event)
        }
        if (tok && last) {
          events.push(['exit', tok, last[2]])
        }
        return events
      }
    }
    return wrapper
  }
}

let runState: {
  allowTables: boolean
  budget: InlineParseBudget | null
  checkpoints: MarkdownBudgetCheckpoint[] | null
} = { allowTables: true, budget: null, checkpoints: null }

/** Runs a parse carrying an earlier settled prefix's budget and records per-container checkpoints. */
export function runWithMarkdownParseBudget<T>(
  initialBudget: InlineParseBudget | undefined,
  run: () => T
): { result: T; checkpoints: MarkdownBudgetCheckpoint[] } {
  const prev = runState
  const checkpoints: MarkdownBudgetCheckpoint[] = []
  runState = { allowTables: prev.allowTables, budget: initialBudget ?? null, checkpoints }
  try {
    return { result: run(), checkpoints }
  } finally {
    runState = prev
  }
}

// Installs bounds before line 1 parses and immediately delegates to the wrapped document constructs.
const initConstruct: Construct = {
  name: INIT_CONSTRUCT_NAME,
  tokenize(effects, ok, nok) {
    installBoundsOnParser(this.parser, runState.allowTables, runState.budget, runState.checkpoints)
    return effects.attempt(this.parser.constructs.document, ok, nok)
  }
}

const literalTextFromMarkdown: FromMarkdownExtension = {
  enter: {
    markdownLiteralText(token) {
      this.enter({ type: 'markdownLiteralText', value: '' }, token)
      this.buffer()
    }
  },
  exit: {
    markdownLiteralText(token) {
      const buffered = this.resume()
      const value = token._orcaLiteralValue ?? buffered
      const node = this.stack.at(-1)
      if (node?.type === 'markdownLiteralText') {
        node.value = value
        node.data = {
          hName: 'span',
          hProperties: { className: [MARKDOWN_LITERAL_TEXT_CLASS] },
          hChildren: [{ type: 'text', value }]
        }
      }
      this.exit(token)
    }
  }
}

/** Bounds runaway Markdown at micromark's real block-to-inline boundary with zero pre-scanning. */
export function remarkMarkdownParseBounds(this: Processor): void {
  const data = this.data()
  const documentInit: ConstructRecord = Object.fromEntries(
    [...DEFAULT_DOCUMENT_CODES, 'null'].map((k) => [k, initConstruct])
  )
  const initExtension: MicromarkExtension = { document: documentInit }
  ;(data.micromarkExtensions ??= []).push(initExtension)
  ;(data.fromMarkdownExtensions ??= []).push(literalTextFromMarkdown)
  const baseParse = this.parser
  if (!baseParse) {
    return
  }
  this.parser = (doc, file) => {
    const active = this.data('micromarkExtensions')
    if (Array.isArray(active)) {
      for (const ext of active) {
        if (ext?.document && ext !== initExtension) {
          for (const key of Object.keys(ext.document)) {
            documentInit[key] ??= initConstruct
          }
        }
      }
      const idx = active.indexOf(initExtension)
      if (idx !== -1 && idx !== active.length - 1) {
        active.splice(idx, 1)
        active.push(initExtension)
      }
    }
    const prev = runState
    runState = { ...prev, allowTables: hasGfmTableDelimiterHint(doc) }
    try {
      return baseParse.call(this, doc, file)
    } finally {
      runState = prev
    }
  }
}

export function hasMarkdownLiteralText(node: Nodes | undefined): boolean {
  return Boolean(
    node &&
    (node.type === 'markdownLiteralText' ||
      ('children' in node && node.children.some(hasMarkdownLiteralText)))
  )
}
