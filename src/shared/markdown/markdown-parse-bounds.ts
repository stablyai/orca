/// <reference types="remark-parse" />
import type { Data, Literal, Nodes } from 'mdast'
import type { Extension as FromMarkdownExtension } from 'mdast-util-from-markdown'
import type * as M from 'micromark-util-types'
import type { Processor } from 'unified'
import * as blockBounds from './markdown-block-bounds'
import * as inlineBudget from './markdown-inline-budget'
export type InlineParseBudget = inlineBudget.InlineParseBudget
export type MarkdownBudgetCheckpoint = { offset: number; budget: InlineParseBudget }
export const MARKDOWN_LITERAL_TEXT_CLASS = 'markdown-literal-text'
const INIT_NAME = 'orcaParseBoundsInit'
const DOC_CODES = [42, 43, 45, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 62, 91]
type LiteralNode = Literal & { type: 'markdownLiteralText'; data?: Data }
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
    markdownLiteralText: LiteralNode
  }
  interface PhrasingContentMap {
    markdownLiteralText: LiteralNode
  }
}
/* oxlint-enable typescript/consistent-type-definitions */
type BufferedWrite = { skip: M.Point | undefined; chunks: M.Chunk[]; task: boolean }
type RunState = {
  allowTables: boolean
  budget: InlineParseBudget | null
  checkpoints: MarkdownBudgetCheckpoint[] | null
}
const ZERO_POINT: M.Point = { line: 1, column: 1, offset: 0, _index: 0, _bufferIndex: -1 }
let runState: RunState = { allowTables: true, budget: null, checkpoints: null }
function transferEvents(events: M.Event[], src: M.Event[], text?: string): void {
  const first = src[0]
  const last = src.at(-1)
  const tok: M.Token | undefined =
    text !== undefined && first && last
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
  for (const event of src) {
    events.push(event)
  }
  src.length = 0
  if (tok && last) {
    events.push(['exit', tok, last[2]])
  }
}
function installBoundsOnParser(parser: M.ParseContext): void {
  if (parser._orcaBoundsInstalled) {
    return
  }
  parser._orcaBoundsInstalled = true
  const { allowTables, budget: initialBudget, checkpoints } = runState
  const openContainers: number[] = []
  const wrappedCache = new WeakMap<M.Construct, M.Construct>()
  const wrapOnce = (c: M.Construct): M.Construct => {
    const w = wrappedCache.get(c) ?? blockBounds.wrapContainerConstruct(c, openContainers)
    return (wrappedCache.set(c, w), w)
  }
  for (const key of Object.keys(parser.constructs.document)) {
    const list = parser.constructs.document[key]
    if (Array.isArray(list)) {
      parser.constructs.document[key] = list
        .filter((c) => c.name !== INIT_NAME)
        .map((c) => (c.exit ? wrapOnce(c) : c))
    }
  }
  const flow = parser.constructs.flow.null
  if (Array.isArray(flow)) {
    parser.constructs.flow.null = allowTables
      ? flow.map((c) => (c.name === 'table' ? blockBounds.wrapTableConstruct(c) : c))
      : flow.filter((c) => c.name !== 'table')
  }
  const origText = parser.text
  const full = parser.constructs.text
  const plain: M.ConstructRecord = { '-5': full['-5'], '-4': full['-4'], '-3': full['-3'] }
  const budget: InlineParseBudget = {
    delims: initialBudget?.delims ?? 0,
    excessWork: initialBudget?.excessWork ?? 0
  }
  parser.text = (from) => {
    const events: M.Event[] = []
    const writes: BufferedWrite[] = []
    let pendingSkip: M.Point | undefined
    const wrapper: M.TokenizeContext = {
      code: null,
      previous: null,
      parser,
      events,
      _contentTypeTextTrailing: false,
      _gfmTasklistFirstContentOfListItem: false,
      now: () => ({ ...ZERO_POINT, ...from }),
      sliceSerialize: () => '',
      sliceStream: () => [],
      defineSkip: (value: M.Point) => ((pendingSkip = value), undefined),
      write(chunks: M.Chunk[]): M.Event[] {
        const trailing = Boolean(wrapper._contentTypeTextTrailing)
        const task = Boolean(wrapper._gfmTasklistFirstContentOfListItem)
        writes.push({ skip: pendingSkip, chunks, task })
        pendingSkip = undefined
        if (chunks.at(-1) !== null) {
          return events
        }
        const text = inlineBudget.serializeMicromarkChunks(writes)
        const literal = inlineBudget.exceedsInlineParseBounds(text, budget)
        parser.constructs.text = literal ? plain : full
        let tokenizer: M.TokenizeContext
        try {
          tokenizer = origText(from)
          tokenizer._contentTypeTextTrailing = trailing
          for (const entry of writes) {
            if (entry.skip) {
              tokenizer.defineSkip(entry.skip)
            }
            tokenizer._gfmTasklistFirstContentOfListItem = !literal && entry.task ? true : undefined
            tokenizer.write(entry.chunks)
            tokenizer._gfmTasklistFirstContentOfListItem = undefined
          }
        } finally {
          parser.constructs.text = full
        }
        writes.length = 0
        const last = tokenizer.events.at(-1)
        if (checkpoints && last) {
          checkpoints.push({ offset: last[1].end.offset, budget: { ...budget } })
        }
        transferEvents(events, tokenizer.events, literal ? text : undefined)
        return events
      }
    }
    return wrapper
  }
}
/** Runs a parse carrying an earlier settled prefix's budget and records per-container checkpoints. */
export function runWithMarkdownParseBudget<T>(
  budget: InlineParseBudget | undefined,
  run: () => T
): { result: T; checkpoints: MarkdownBudgetCheckpoint[] } {
  const prev = runState
  const checkpoints: MarkdownBudgetCheckpoint[] = []
  runState = { allowTables: prev.allowTables, budget: budget ?? null, checkpoints }
  try {
    return { result: run(), checkpoints }
  } finally {
    runState = prev
  }
}
// Installs bounds before line 1 parses and immediately delegates to the wrapped document constructs.
const initConstruct: M.Construct = {
  name: INIT_NAME,
  tokenize(effects, ok, nok) {
    installBoundsOnParser(this.parser)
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
  const docInit: M.ConstructRecord = Object.fromEntries(
    [...DOC_CODES, 'null'].map((k) => [k, initConstruct])
  )
  const initExt: M.Extension = { document: docInit }
  ;(data.micromarkExtensions ??= []).push(initExt)
  ;(data.fromMarkdownExtensions ??= []).push(literalTextFromMarkdown)
  const baseParse = this.parser
  if (!baseParse) {
    return
  }
  this.parser = (doc, file) => {
    const active = this.data('micromarkExtensions')
    if (Array.isArray(active)) {
      for (const ext of active) {
        if (ext?.document && ext !== initExt) {
          for (const key of Object.keys(ext.document)) {
            docInit[key] ??= initConstruct
          }
        }
      }
      const idx = active.indexOf(initExt)
      if (idx !== -1 && idx !== active.length - 1) {
        active.push(...active.splice(idx, 1))
      }
    }
    const prev = runState
    runState = { ...prev, allowTables: blockBounds.hasGfmTableDelimiterHint(doc) }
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
