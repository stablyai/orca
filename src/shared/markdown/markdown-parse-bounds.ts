/// <reference types="remark-parse" />

import type { Data, Literal, Nodes, PhrasingContent } from 'mdast'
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

type MarkdownLiteralTextNode = Literal & {
  type: 'markdownLiteralText'
  data?: Data
}

declare module 'micromark-util-types' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Declaration merging registers parser tokens.
  interface TokenTypeMap {
    markdownLiteralText: 'markdownLiteralText'
  }
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Declaration merging extends upstream tokens.
  interface Token {
    _orcaLiteralValue?: string
  }
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Declaration merging marks bounded parser instances.
  interface ParseContext {
    _orcaBoundsInstalled?: boolean
  }
}

declare module 'mdast' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Declaration merging registers literal nodes.
  interface RootContentMap {
    markdownLiteralText: MarkdownLiteralTextNode
  }
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Declaration merging registers literal phrasing nodes.
  interface PhrasingContentMap {
    markdownLiteralText: MarkdownLiteralTextNode
  }
}

type BufferedWrite = { skip: Point | undefined; chunks: Chunk[]; tasklist: boolean }

function replayWrites(
  tokenizer: TokenizeContext,
  writes: readonly BufferedWrite[],
  trailingFlag: boolean,
  forwardTasklist: boolean
): void {
  if (trailingFlag) {
    tokenizer._contentTypeTextTrailing = true
  }
  for (const entry of writes) {
    if (entry.skip) {
      tokenizer.defineSkip(entry.skip)
    }
    if (forwardTasklist && entry.tasklist) {
      tokenizer._gfmTasklistFirstContentOfListItem = true
    }
    tokenizer.write(entry.chunks)
    if (forwardTasklist && entry.tasklist) {
      tokenizer._gfmTasklistFirstContentOfListItem = undefined
    }
  }
}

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
  const wrapOnce = (construct: Construct): Construct => {
    let wrapped = wrappedCache.get(construct)
    if (!wrapped) {
      wrapped = wrapContainerConstruct(construct, openContainers)
      wrappedCache.set(construct, wrapped)
    }
    return wrapped
  }

  for (const key of Object.keys(parser.constructs.document)) {
    const list = parser.constructs.document[key]
    if (Array.isArray(list)) {
      parser.constructs.document[key] = list
        .filter((construct) => construct.name !== INIT_CONSTRUCT_NAME)
        .map((construct) => (construct.exit ? wrapOnce(construct) : construct))
    }
  }

  const flowNull = parser.constructs.flow.null
  if (Array.isArray(flowNull)) {
    parser.constructs.flow.null = allowTables
      ? flowNull.map((c) => (c.name === 'table' ? wrapTableConstruct(c) : c))
      : flowNull.filter((c) => c.name !== 'table')
  }

  const origText = parser.text
  const fullTextConstructs = parser.constructs.text
  const plainTextConstructs: ConstructRecord = {
    '-5': fullTextConstructs['-5'],
    '-4': fullTextConstructs['-4'],
    '-3': fullTextConstructs['-3']
  }
  const budget: InlineParseBudget = initialBudget
    ? { delims: initialBudget.delims, excessWork: initialBudget.excessWork }
    : { delims: 0, excessWork: 0 }

  parser.text = (from) => {
    const events: Event[] = []
    const writes: BufferedWrite[] = []
    let pendingSkip: Point | undefined
    const defaultPoint: Point = {
      line: from?.line ?? 1,
      column: from?.column ?? 1,
      offset: from?.offset ?? 0,
      _index: 0,
      _bufferIndex: -1
    }
    const wrapper: TokenizeContext = {
      code: null,
      previous: null,
      parser,
      events,
      _contentTypeTextTrailing: false,
      _gfmTasklistFirstContentOfListItem: false,
      now: () => defaultPoint,
      sliceSerialize: () => '',
      sliceStream: () => [],
      defineSkip(value: Point): undefined {
        pendingSkip = value
        return undefined
      },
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
        let tokenizer: TokenizeContext
        if (literal) {
          parser.constructs.text = plainTextConstructs
        }
        try {
          tokenizer = origText(from)
          replayWrites(tokenizer, writes, trailing, !literal)
        } finally {
          parser.constructs.text = fullTextConstructs
        }
        const first = tokenizer.events[0]
        const last = tokenizer.events.at(-1)
        if (checkpoints && last) {
          checkpoints.push({
            offset: last[1].end.offset,
            budget: { delims: budget.delims, excessWork: budget.excessWork }
          })
        }
        const literalToken: Token | undefined =
          literal && first && last
            ? {
                type: 'markdownLiteralText',
                start: first[1].start,
                end: last[1].end,
                _orcaLiteralValue: text
              }
            : undefined
        if (literalToken && first) {
          events.push(['enter', literalToken, first[2]])
        }
        for (const event of tokenizer.events) {
          events.push(event)
        }
        if (literalToken && last) {
          events.push(['exit', literalToken, last[2]])
        }
        return events
      }
    }
    return wrapper
  }
}

let currentAllowTables = true
let currentInitialBudget: InlineParseBudget | null = null
let currentCheckpoints: MarkdownBudgetCheckpoint[] | null = null

/** Runs a parse carrying an earlier settled prefix's budget and records per-container checkpoints. */
export function runWithMarkdownParseBudget<T>(
  initialBudget: InlineParseBudget | undefined,
  run: () => T
): { result: T; checkpoints: MarkdownBudgetCheckpoint[] } {
  const prevBudget = currentInitialBudget
  const prevCheckpoints = currentCheckpoints
  const checkpoints: MarkdownBudgetCheckpoint[] = []
  currentInitialBudget = initialBudget ?? null
  currentCheckpoints = checkpoints
  try {
    return { result: run(), checkpoints }
  } finally {
    currentInitialBudget = prevBudget
    currentCheckpoints = prevCheckpoints
  }
}

// Installs bounds before line 1 parses and immediately delegates to the wrapped document constructs.
const initConstruct: Construct = {
  name: INIT_CONSTRUCT_NAME,
  tokenize(effects, ok, nok) {
    installBoundsOnParser(this.parser, currentAllowTables, currentInitialBudget, currentCheckpoints)
    return effects.attempt(this.parser.constructs.document, ok, nok)
  }
}

const literalTextFromMarkdown: FromMarkdownExtension = {
  enter: {
    markdownLiteralText(token) {
      const node: PhrasingContent = { type: 'markdownLiteralText', value: '' }
      this.enter(node, token)
      this.buffer()
    }
  },
  exit: {
    markdownLiteralText(token) {
      const buffered = this.resume()
      const value = token._orcaLiteralValue ?? buffered
      const node = this.stack.at(-1)
      if (node && node.type === 'markdownLiteralText') {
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
  const documentInit: ConstructRecord = { null: initConstruct }
  for (const code of DEFAULT_DOCUMENT_CODES) {
    documentInit[code] = initConstruct
  }
  const initExtension: MicromarkExtension = { document: documentInit }
  ;(data.micromarkExtensions ??= []).push(initExtension)
  ;(data.fromMarkdownExtensions ??= []).push(literalTextFromMarkdown)
  const baseParse = this.parser
  if (baseParse) {
    this.parser = (doc, file) => {
      const activeExtensions = this.data('micromarkExtensions')
      if (Array.isArray(activeExtensions)) {
        for (const ext of activeExtensions) {
          if (ext?.document && ext !== initExtension) {
            for (const key of Object.keys(ext.document)) {
              documentInit[key] ??= initConstruct
            }
          }
        }
        const idx = activeExtensions.indexOf(initExtension)
        if (idx !== -1 && idx !== activeExtensions.length - 1) {
          activeExtensions.splice(idx, 1)
          activeExtensions.push(initExtension)
        }
      }
      const previous = currentAllowTables
      currentAllowTables = hasGfmTableDelimiterHint(doc)
      try {
        return baseParse.call(this, doc, file)
      } finally {
        currentAllowTables = previous
      }
    }
  }
}

export function hasMarkdownLiteralText(node: Nodes | undefined): boolean {
  if (!node) {
    return false
  }
  return (
    node.type === 'markdownLiteralText' ||
    ('children' in node && node.children.some(hasMarkdownLiteralText))
  )
}
