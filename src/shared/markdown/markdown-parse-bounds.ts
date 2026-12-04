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
import { GFM_TABLE_HINT, wrapContainerConstruct, wrapTableConstruct } from './markdown-block-bounds'
import {
  exceedsInlineParseBounds,
  serializeMicromarkChunks,
  type InlineParseBudget
} from './markdown-inline-budget'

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

function installBoundsOnParser(parser: ParseContext, allowTables: boolean): void {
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
    if (!Array.isArray(list)) {
      continue
    }
    parser.constructs.document[key] = list
      .filter((construct) => construct.name !== INIT_CONSTRUCT_NAME)
      .map((construct) => (construct.exit ? wrapOnce(construct) : construct))
  }

  const flowNull = parser.constructs.flow.null
  if (Array.isArray(flowNull)) {
    parser.constructs.flow.null = allowTables
      ? flowNull.map((construct) =>
          construct.name === 'table' ? wrapTableConstruct(construct) : construct
        )
      : flowNull.filter((construct) => construct.name !== 'table')
  }

  const origText = parser.text
  const fullTextConstructs = parser.constructs.text
  const plainTextConstructs: ConstructRecord = {
    '-5': fullTextConstructs['-5'],
    '-4': fullTextConstructs['-4'],
    '-3': fullTextConstructs['-3']
  }
  const budget: InlineParseBudget = { delims: 0, excessWork: 0 }

  parser.text = (from) => {
    const events: Event[] = []
    const writes: BufferedWrite[] = []
    let pendingSkip: Point | undefined
    let trailingFlag = false
    let tasklistFlag = false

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
      get _contentTypeTextTrailing(): boolean {
        return trailingFlag
      },
      set _contentTypeTextTrailing(value: boolean) {
        trailingFlag = value
      },
      get _gfmTasklistFirstContentOfListItem(): boolean {
        return tasklistFlag
      },
      set _gfmTasklistFirstContentOfListItem(value: boolean) {
        tasklistFlag = value
      },
      now: () => defaultPoint,
      sliceSerialize: () => '',
      sliceStream: () => [],
      defineSkip(value: Point): undefined {
        pendingSkip = value
        return undefined
      },
      write(chunks: Chunk[]): Event[] {
        writes.push({ skip: pendingSkip, chunks, tasklist: tasklistFlag })
        pendingSkip = undefined
        if (chunks.at(-1) !== null) {
          return events
        }
        const text = serializeMicromarkChunks(writes)
        if (exceedsInlineParseBounds(text, budget)) {
          let tokenizer: TokenizeContext
          parser.constructs.text = plainTextConstructs
          try {
            tokenizer = origText(from)
            replayWrites(tokenizer, writes, trailingFlag, false)
          } finally {
            parser.constructs.text = fullTextConstructs
          }
          const first = tokenizer.events[0]
          const last = tokenizer.events.at(-1)
          if (first && last) {
            const literalToken: Token = {
              type: 'markdownLiteralText',
              start: first[1].start,
              end: last[1].end,
              _orcaLiteralValue: text
            }
            events.push(['enter', literalToken, first[2]])
            for (const event of tokenizer.events) {
              events.push(event)
            }
            events.push(['exit', literalToken, last[2]])
          }
        } else {
          const tokenizer = origText(from)
          replayWrites(tokenizer, writes, trailingFlag, true)
          for (const event of tokenizer.events) {
            events.push(event)
          }
        }
        return events
      }
    }
    return wrapper
  }
}

let currentAllowTables = true

// Installs bounds before line 1 parses and immediately delegates to the wrapped document constructs.
const initConstruct: Construct = {
  name: INIT_CONSTRUCT_NAME,
  tokenize(effects, ok, nok) {
    installBoundsOnParser(this.parser, currentAllowTables)
    return effects.attempt(this.parser.constructs.document, ok, nok)
  }
}

function createDocumentInit(): ConstructRecord {
  const record: ConstructRecord = { null: initConstruct }
  for (const code of DEFAULT_DOCUMENT_CODES) {
    record[code] = initConstruct
  }
  return record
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
  const documentInit = createDocumentInit()
  const initExtension: MicromarkExtension = { document: documentInit }
  ;(data.micromarkExtensions ??= []).push(initExtension)
  ;(data.fromMarkdownExtensions ??= []).push(literalTextFromMarkdown)
  const baseParse = this.parser
  if (baseParse) {
    this.parser = (doc, file) => {
      const activeExtensions = this.data('micromarkExtensions')
      if (Array.isArray(activeExtensions)) {
        for (const ext of activeExtensions) {
          const docMap = ext?.document
          if (docMap && ext !== initExtension) {
            for (const key of Object.keys(docMap)) {
              if (!(key in documentInit)) {
                documentInit[key] = initConstruct
              }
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
      currentAllowTables = GFM_TABLE_HINT.test(doc)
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
  if (node.type === 'markdownLiteralText') {
    return true
  }
  return 'children' in node && node.children.some(hasMarkdownLiteralText)
}
