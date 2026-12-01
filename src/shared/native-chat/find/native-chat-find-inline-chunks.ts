const LINK_REF_DEF = /^[ \t]{0,3}\[[^\]]+\]:/m
export const BLOCK_PREFIX_OR_SETEXT =
  /^(?: {4}|\t|[ \t]{0,3}(?:#{1,6}(?:[ \t]|$)|>|[-+*][ \t]|\d{1,9}[.)][ \t]|`{3,}|~{3,}|(?:=+|-+)[ \t]*$|([-*_])(?:[ \t]*\1){2,}[ \t]*$))/m
const VOID_TAGS = new Set(
  'area,base,br,col,embed,hr,img,input,link,meta,param,source,track,wbr'.split(',')
)
const NON_INLINE_TAGS = new Set(
  'script,style,pre,textarea,title,table,thead,tbody,tr,td,th'.split(',')
)
export const INLINE_CHUNK_TARGET_CHARS = 2048
const isSpace = (ch: string | undefined): boolean =>
  !ch || ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r'
const countRun = (text: string, from: number, ch: string): number => {
  let run = 1
  while (text[from + run] === ch) {
    run += 1
  }
  return run
}
function scanHtmlTagEnd(block: string, from: number, stack: string[]): number {
  if (block.startsWith('<!--', from)) {
    const closeAt = block.indexOf('-->', from + 4)
    return closeAt === -1 ? -1 : closeAt + 2
  }
  const nextCh = block[from + 1]
  if (nextCh !== '/' && !(nextCh && /[A-Za-z]/.test(nextCh))) {
    return from
  }
  const gt = block.indexOf('>', from + 1)
  if (gt === -1) {
    return -1
  }
  const inside = block.slice(from + 1, gt)
  if (inside.includes('://') || (inside.includes('@') && !inside.includes(' '))) {
    return gt
  }
  if (nextCh === '/') {
    const close = /^\/([a-z][a-z0-9-]*)\s*$/i.exec(inside)
    if (!close || stack.at(-1) !== close[1]!.toLowerCase()) {
      return -1
    }
    stack.pop()
    return gt
  }
  const open = /^([a-z][a-z0-9-]*)(?:[\s/]|$)/i.exec(inside)
  if (!open || NON_INLINE_TAGS.has(open[1]!.toLowerCase())) {
    return -1
  }
  const tag = open[1]!.toLowerCase()
  if (!VOID_TAGS.has(tag) && !inside.trimEnd().endsWith('/')) {
    stack.push(tag)
  }
  return gt
}
/** Splits a long single paragraph at balanced inline markdown/HTML whitespace boundaries. */
export function splitStableInlineChunks(
  block: string,
  targetChars = INLINE_CHUNK_TARGET_CHARS
): string[] | null {
  if (
    block.length <= targetChars ||
    block.includes('|') ||
    LINK_REF_DEF.test(block) ||
    BLOCK_PREFIX_OR_SETEXT.test(block)
  ) {
    return null
  }
  const chunks: string[] = []
  const htmlStack: string[] = []
  let start = 0
  let tick = 0
  let dollar = 0
  let dblDollar = false
  let parenMath = false
  let bracketMath = false
  let brackets = 0
  let parens = 0
  let starMask = 0
  let underMask = 0
  let tilde = 0
  for (let i = 0; i < block.length; i++) {
    const ch = block[i]!
    if (tick > 0) {
      if (ch === '`') {
        const run = countRun(block, i, '`')
        if (run === tick) {
          tick = 0
        }
        i += run - 1
      }
      continue
    }
    if (ch === '\\') {
      const next = block[++i]
      if (next === '(' || next === ')') {
        parenMath = next === '('
      } else if (next === '[' || next === ']') {
        bracketMath = next === '['
      }
      continue
    }
    if (ch === '`') {
      tick = countRun(block, i, '`')
      i += tick - 1
      continue
    }
    if (ch === '$') {
      if (block[i + 1] === '$') {
        dblDollar = !dblDollar
        i += 1
      } else if (!dblDollar) {
        dollar ^= 1
      }
      continue
    }
    if (dblDollar || parenMath || bracketMath || dollar !== 0) {
      continue
    }
    if (ch === '<') {
      const end = scanHtmlTagEnd(block, i, htmlStack)
      if (end === -1) {
        return null
      }
      i = end
      continue
    }
    if (ch === '[' || ch === ']' || ch === '(' || ch === ')') {
      brackets += Number(ch === '[') - Number(ch === ']')
      parens += Number(ch === '(') - Number(ch === ')')
      if (brackets < 0 || parens < 0) {
        return null
      }
    } else if (ch === '*' || ch === '_' || ch === '~') {
      const run = countRun(block, i, ch)
      const prev = block[i - 1]
      const next = block[i + run]
      const nonFlanking =
        (isSpace(prev) && isSpace(next)) ||
        (ch === '_' &&
          Boolean(prev && next && /[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(next)))
      if (!nonFlanking) {
        const bit = 1 << Math.min(run, 3)
        if (ch === '*') {
          starMask ^= bit
        } else if (ch === '_') {
          underMask ^= bit
        } else if (run >= 2) {
          tilde ^= 1
        }
      }
      i += run - 1
    } else if (
      ch === ' ' &&
      i - start >= targetChars &&
      i + 1 < block.length &&
      block[i - 1] !== ' ' &&
      block[i - 1] !== '\n' &&
      block[i + 1] !== ' ' &&
      block[i + 1] !== '\n' &&
      htmlStack.length === 0 &&
      (brackets | parens | starMask | underMask | tilde) === 0
    ) {
      chunks.push(block.slice(start, i))
      start = i + 1
    }
  }
  return chunks.length > 0 ? [...chunks, block.slice(start)] : null
}
