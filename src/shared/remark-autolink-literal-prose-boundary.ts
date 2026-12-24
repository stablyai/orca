import type { Processor } from 'unified'
import type { VFile } from 'vfile'
import { splitAtProseUrlTerminators } from './text/prose-url-boundary'

type MarkdownNode = {
  type: string
  title?: null
  url?: string
  value?: string
  position?: { start: { offset?: number }; end: { offset?: number } }
  children?: MarkdownNode[]
}

const EMPHASIS_RUN = /^([*_])\1{0,2}$/
const PLAIN_WORD = /^[\p{L}\p{N}]+$/u
// GFM trims no part of a url that ends in one of these characters.
const PLAIN_URL =
  /^(\*{0,3}|~{1,2})((?:https?:\/\/|www\.)[a-z\d](?:[a-z\d.-]*(?:[/:?#][^\s<\]]*)?[a-z\d/=#%+-])?)(\*{0,3}|~{1,2})$/i
// Each parse sets up a whole parser (~0.1 ms), so a tree of cut bold urls stays within a frame.
const MAX_BOLD_CUT_PARSES = 32

/** The text of a bare-url link written as itself, not `<url>` or `[url](url)`. */
function autolinkLiteralText(node: MarkdownNode): { text: string; start: number } | null {
  const [child, ...rest] = node.children ?? []
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  if (node.type !== 'link' || child?.type !== 'text' || rest.length > 0) {
    return null
  }
  if (child.value === undefined || start === undefined || end === undefined) {
    return null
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
  if ((opener[0] === '~' || closer[0] === '~') && (opener !== closer || text.includes('~'))) {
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

function isCutAfterBold(pieces: string[]): boolean {
  return pieces.some((piece, index) => pieces[index + 1] === '' && piece.endsWith('*'))
}

function onlyChild(node: MarkdownNode): MarkdownNode | undefined {
  return node.children?.length === 1 ? node.children[0] : undefined
}

// In `**url**和**url**` or `~~url~~、~~url~~` GFM pairs only the outer runs, as the url still holds the inner ones.
function emphasizedUrlPieces(node: MarkdownNode, source: string): string[] {
  const inner = node.type === 'emphasis' ? onlyChild(node) : node
  const url = inner?.type === 'strong' || inner?.type === 'delete' ? onlyChild(inner) : inner
  const literal = url ? autolinkLiteralText(url) : null
  const start = node.position?.start.offset
  if (!literal || start === undefined) {
    return []
  }
  const run = source.slice(start, literal.start)
  const pieces = splitAtProseUrlTerminators(source.slice(start, node.position?.end.offset))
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
    before.endsWith('\\') ||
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

// GFM stops bare URLs at whitespace and trims ASCII punctuation only; split prose punctuation so its own balanced-parenthesis rules exclude trailing )。 correctly.
export function remarkAutolinkLiteralProseBoundary(
  this: Processor
): (tree: MarkdownNode, file: VFile) => void {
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

  const splitAutolinkLiterals = (
    node: MarkdownNode,
    source: string,
    remaining: { boldCutParses: number }
  ): void => {
    if (!node.children) {
      return
    }
    const children: MarkdownNode[] = []
    for (const child of node.children) {
      const literal = autolinkLiteralText(child)
      const pieces = literal
        ? splitAtProseUrlTerminators(literal.text)
        : emphasizedUrlPieces(child, source)
      const plain = pieces.map((piece, index) => plainPiece(piece, index, strikesSingleTilde))
      const parses = isCutAfterBold(pieces) || !literal ? plain.filter((nodes) => !nodes).length : 0
      if (pieces.length < 2 || parses > remaining.boldCutParses) {
        if (parses <= remaining.boldCutParses) {
          splitAutolinkLiterals(child, source, remaining)
        }
        children.push(child)
        continue
      }
      remaining.boldCutParses -= parses
      const split = pieces.flatMap((piece, index) => plain[index] ?? parseInline(piece))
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
    splitAutolinkLiterals(tree, String(file), { boldCutParses: MAX_BOLD_CUT_PARSES })
}
