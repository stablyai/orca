import type { Attempt, Code, Construct, Effects, Extension, State } from 'micromark-util-types'
import type { Processor } from 'unified'
import type { VFile } from 'vfile'
import {
  isBackslashEscaped,
  isProseUrlTerminator,
  splitAtProseUrlTerminators
} from '../text/prose-url-boundary'

type MarkdownNode = {
  type: string
  title?: null
  url?: string
  value?: string
  position?: { start: { offset?: number }; end: { offset?: number } }
  children?: MarkdownNode[]
}

type CutPieces = {
  pieces: string[]
  plain: (MarkdownNode[] | null)[]
  run: 'strike' | 'bold' | null
  /** Parser runs that count toward the run's cap. */
  parses: number
  /** Characters those runs read again after a strike cut. */
  parsedChars: number
}

const EMPHASIS_RUN = /^([*_])\1{0,2}$/
const PLAIN_WORD = /^[\p{L}\p{N}]+$/u
// GFM trims no part of a url that ends in one of these characters.
const PLAIN_URL =
  /^(\*{0,3}|~{1,2})((?:https?:\/\/|www\.)[a-z\d](?:[a-z\d.-]*(?:[/:?#][^\s<\]]*)?[\p{L}\p{N}/=#%+-])?)(\*{0,3}|~{1,2})$/iu
// Each parse sets up a whole parser (~0.1 ms), so a tree of cut urls stays within a frame.
const MAX_CUT_PARSES = { bold: 32, strike: 32, unpositioned: 32 }
// One piece can hold thousands of `~~`, so its length needs a limit too.
const MAX_STRIKE_CUT_CHARS = 1024

/** The text of a bare-url link written as itself, not `<url>` or `[url](url)`. */
function autolinkLiteralText(node: MarkdownNode): { text: string; start: number } | null {
  const [child, ...rest] = node.children ?? []
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  if (node.type !== 'link' || child?.type !== 'text' || rest.length > 0) {
    return null
  }
  if (child.value === undefined) {
    return null
  }
  if (start === undefined || end === undefined) {
    // GFM finds a `www.` right after a letter or prose mark in the finished text, which has no positions.
    return { text: child.value, start: Infinity }
  }
  return end - start === child.value.length ? { text: child.value, start } : null
}

function emphasized(link: MarkdownNode, runLength: number): MarkdownNode {
  const inner = runLength > 1 ? { type: 'strong', children: [link] } : link
  return runLength % 2 === 1 ? { type: 'emphasis', children: [inner] } : inner
}

/** What parsing the piece gives, if it is a prose mark, a word or a url whose end is unambiguous. */
function plainPiece(
  piece: string,
  index: number,
  strikesSingleTilde: () => boolean
): MarkdownNode[] | null {
  if (!piece) {
    return []
  }
  if (index % 2 === 1 || PLAIN_WORD.test(piece)) {
    return [{ type: 'text', value: piece }]
  }
  const [, opener, text, closer] = PLAIN_URL.exec(piece) ?? []
  if (!text || (opener && closer && opener !== closer)) {
    return null
  }
  if ((opener[0] === '~' || closer[0] === '~') && text.includes('~')) {
    return null
  }
  const url = /^www/i.test(text) ? `http://${text}` : text
  const link = { type: 'link', title: null, url, children: [{ type: 'text', value: text }] }
  if (opener && closer) {
    if (opener[0] === '~') {
      return opener === '~' && !strikesSingleTilde()
        ? [{ type: 'text', value: opener }, link, { type: 'text', value: closer }]
        : [{ type: 'delete', children: [link] }]
    }
    return [emphasized(link, opener.length)]
  }
  return [
    ...(opener ? [{ type: 'text', value: opener }] : []),
    link,
    ...(closer ? [{ type: 'text', value: closer }] : [])
  ]
}

/** Which run a cut follows or, for `~~`, comes before. */
function cutRun(pieces: string[]): CutPieces['run'] {
  const isCut = (piece: string, index: number): boolean => index % 2 === 1 && !piece
  if (
    pieces.some(
      (piece, index) =>
        isCut(piece, index) &&
        (pieces[index - 1].endsWith('~') || pieces[index + 1].startsWith('~~'))
    )
  ) {
    return 'strike'
  }
  return pieces.some((piece, index) => isCut(piece, index) && pieces[index - 1].endsWith('*'))
    ? 'bold'
    : null
}

/** The pieces of a bare url's text, cut as if it held the `~~` right before and after it. */
function literalPieces(
  { text, start }: { text: string; start: number },
  source: string,
  previous: MarkdownNode | undefined,
  endsAtStrike: boolean
): string[] {
  if (!endsAtStrike) {
    return splitAtProseUrlTerminators(text, false)
  }
  // A `~~` that already opened or closed a `delete` is no longer in the text before the url.
  const opened =
    previous?.type === 'text' &&
    previous.value?.endsWith('~~') &&
    /^[^~]?~~$/.test(source.slice(Math.max(0, start - 3), start)) &&
    !isBackslashEscaped(source, start - 2)
  const opener = opened ? '~~' : ''
  const end = start + text.length
  // GFM trims every `~` after a url, and only a run of two can close a strike.
  const closed =
    source.startsWith('~~', end) && source[end + 2] !== '~' && !isBackslashEscaped(source, end)
  const closer = closed ? '~~' : ''
  const pieces = splitAtProseUrlTerminators(opener + text + closer)
  pieces[0] = pieces[0].slice(opener.length)
  pieces.push(pieces.pop()!.slice(0, closer ? -closer.length : undefined))
  return pieces
}

function onlyChild(node: MarkdownNode): MarkdownNode | undefined {
  return node.children?.length === 1 ? node.children[0] : undefined
}

// In `**url**和**url**` or `~~url~~、~~url~~` GFM pairs only the outer runs, as the url still holds the inner ones.
function emphasizedUrlPieces(node: MarkdownNode, source: string, endsAtStrike: boolean): string[] {
  const inner = node.type === 'emphasis' ? onlyChild(node) : node
  const url = inner?.type === 'strong' || inner?.type === 'delete' ? onlyChild(inner) : inner
  const literal = url ? autolinkLiteralText(url) : null
  const start = node.position?.start.offset
  if (!literal || literal.start === Infinity || start === undefined) {
    return []
  }
  const run = source.slice(start, literal.start)
  const pieces = splitAtProseUrlTerminators(
    source.slice(start, node.position?.end.offset),
    endsAtStrike
  )
  return pieces[0].endsWith(run) ? pieces : []
}

function removePositions(node: MarkdownNode): void {
  delete node.position
  node.children?.forEach(removePositions)
}

// GFM paired emphasis while the uncut url still held its closing run, so pair it with the same run right before the url.
function emphasizeCutUrl(
  children: MarkdownNode[],
  split: MarkdownNode[],
  urlPiece: string,
  source: string,
  urlStart: number,
  strikesSingleTilde: () => boolean
): void {
  const previous = children.at(-1)
  const [link, closer] = split
  const run = closer?.type === 'text' ? closer.value : undefined
  const strike = run === '~~' || (run === '~' && strikesSingleTilde())
  if (
    link?.type !== 'link' ||
    !run ||
    (!EMPHASIS_RUN.test(run) && !strike) ||
    !urlPiece.endsWith(run)
  ) {
    return
  }
  if (previous?.type !== 'text') {
    return
  }
  const runStart = urlStart - run.length
  const before = source.slice(Math.max(0, runStart - 2), runStart)
  if (
    source.slice(runStart, urlStart) !== run ||
    isBackslashEscaped(source, runStart) ||
    before.endsWith(run[0])
  ) {
    return
  }
  // A bare url starts alphanumeric, so the run opens; `_` cannot also follow a word character.
  if (run[0] === '_' && before && !/[\s\p{P}\p{S}]$/u.test(before)) {
    return
  }
  if (!previous.value?.endsWith(run)) {
    return
  }
  previous.value = previous.value.slice(0, -run.length)
  if (!previous.value) {
    children.pop()
  }
  if (strike) {
    split.splice(0, 2, { type: 'delete', children: [link] })
    return
  }
  split.splice(0, 2, emphasized(link, run.length))
}

function isConstruct(part: Parameters<Attempt>[0]): part is Construct {
  return !Array.isArray(part) && typeof part.tokenize === 'function'
}

/** A bare-url rule that reads a prose mark as the end of the text, so the Markdown after the mark is still parsed. */
function endAtProseMark(construct: Construct): Construct {
  return {
    ...construct,
    tokenize(effects, ok, nok) {
      let current: Code = null
      let isDone = false
      // Micromark expects the character it handed out back, not the end that the rule was told.
      const giveBack =
        (state: State): State =>
        () =>
          state(current)
      const leave = (state: State): State =>
        giveBack((code) => {
          isDone = true
          return state(code)
        })
      const nested =
        (attempt: Attempt): Attempt =>
        (part, onOk, onNok) =>
          attempt(
            isConstruct(part)
              ? {
                  ...part,
                  tokenize(_, partOk, partNok) {
                    return part.tokenize.call(
                      this,
                      ruleEffects,
                      giveBack(partOk),
                      giveBack(partNok)
                    )
                  }
                }
              : part,
            onOk,
            onNok
          )
      const ruleEffects: Effects = {
        ...effects,
        attempt: nested(effects.attempt),
        check: nested(effects.check)
      }
      const read =
        (state: State): State =>
        (code) => {
          current = code
          const isMark =
            code !== null && code > 127 && isProseUrlTerminator(String.fromCharCode(code))
          const next = state(isMark ? null : code)
          return isDone || !next ? next : read(next)
        }
      return read(construct.tokenize.call(this, ruleEffects, leave(ok), leave(nok)))
    }
  }
}

/** A copy of the extension, as GFM's is shared by processors, whose bare-url rules end at prose marks. */
function endUrlsAtProseMarks(extension: Extension): Extension {
  const text = { ...extension.text }
  for (const start of [72, 87, 104, 119]) {
    text[start] = [text[start] ?? []]
      .flat()
      .map((rule) =>
        rule.name === 'protocolAutolink' || rule.name === 'wwwAutolink'
          ? endAtProseMark(rule)
          : rule
      )
  }
  return { ...extension, text }
}

/** Finished text to parse once more for its `www.` urls only. */
const escapeAroundWwwUrls = (text: string): string =>
  text.replace(/www\.[\w.-]*(?:[/:?#]\S*)?|[\\`*_[\]<>!~&]/gi, (match) =>
    match.length > 1 ? match : `\\${match}`
  )

// GFM stops bare URLs at whitespace and trims ASCII punctuation only; split prose punctuation so its own balanced-parenthesis rules exclude trailing )。 correctly.
export function remarkAutolinkLiteralProseBoundary(
  this: Processor
): (tree: MarkdownNode, file: VFile) => void {
  const data = this.data()
  data.micromarkExtensions = data.micromarkExtensions?.map(endUrlsAtProseMarks)

  const parseInline = (text: string): MarkdownNode[] => {
    const tree: MarkdownNode = this.parse(text)
    const [paragraph] = tree.children ?? []
    if (paragraph?.type !== 'paragraph' || !paragraph.children) {
      return [{ type: 'text', value: text }]
    }
    paragraph.children.forEach(removePositions)
    return paragraph.children
  }

  // Agent text turns single-tilde strikethrough off, since `~` also marks ranges.
  let singleTildeStrikes: boolean | undefined
  const strikesSingleTilde = (): boolean =>
    (singleTildeStrikes ??= parseInline('~a~')[0]?.type === 'delete')

  const readPieces = (pieces: string[]): CutPieces => {
    const plain = pieces.map((piece, index) => plainPiece(piece, index, strikesSingleTilde))
    const run = cutRun(pieces)
    const parsed = run ? pieces.filter((_, index) => !plain[index]) : []
    const parsedChars = run === 'strike' ? parsed.join('').length : 0
    return { pieces, plain, run, parses: parsed.length, parsedChars }
  }

  const splitAutolinkLiterals = (
    node: MarkdownNode,
    source: string,
    remaining: typeof MAX_CUT_PARSES & { strikeChars: number },
    endsAtStrike = true
  ): void => {
    if (!node.children) {
      return
    }
    const isOverCap = ({ run, parses, parsedChars }: CutPieces): boolean =>
      run !== null && (parses > remaining[run] || parsedChars > remaining.strikeChars)
    const children: MarkdownNode[] = []
    for (const child of node.children) {
      const literal = autolinkLiteralText(child)
      const read = (strike: boolean): CutPieces =>
        readPieces(
          literal
            ? literalPieces(literal, source, children.at(-1), strike)
            : emphasizedUrlPieces(child, source, strike)
        )
      let cut = read(endsAtStrike)
      const isStrikeOverCap = cut.run === 'strike' && isOverCap(cut)
      if (isStrikeOverCap) {
        cut = read(false)
      }
      const { pieces, plain, run, parses, parsedChars } = cut
      if (pieces.length < 2 || isOverCap(cut)) {
        splitAutolinkLiterals(child, source, remaining, endsAtStrike && !isStrikeOverCap)
        children.push(child)
        continue
      }
      if (run) {
        remaining[run] -= parses
        remaining.strikeChars -= parsedChars
      }
      // A link found in the finished text has only `www.` urls left to parse; its text no longer shows what was escaped.
      const isParsed = literal?.start === Infinity
      const split = pieces.flatMap((piece, index) => {
        const known = plain[index]
        if (known || !isParsed) {
          return known ?? parseInline(piece)
        }
        if (remaining.unpositioned === 0 || (index > 0 && !/www\./i.test(piece))) {
          return { type: 'text', value: piece }
        }
        remaining.unpositioned--
        return parseInline(index > 0 ? escapeAroundWwwUrls(piece) : piece)
      })
      if (literal) {
        emphasizeCutUrl(children, split, pieces[0], source, literal.start, strikesSingleTilde)
      }
      for (const part of split) {
        children.push(part)
      }
    }
    node.children = children
  }

  return (tree, file) =>
    splitAutolinkLiterals(tree, String(file), {
      ...MAX_CUT_PARSES,
      strikeChars: MAX_STRIKE_CUT_CHARS
    })
}
