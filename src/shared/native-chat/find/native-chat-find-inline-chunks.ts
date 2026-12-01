const LINK_REF_DEF = /^[ \t]{0,3}\[[^\]]+\]:/m
const BLOCK_PREFIX_OR_SETEXT =
  /^(?: {4}|\t|[ \t]{0,3}(?:#{1,6}(?:[ \t]|$)|>|[-+*][ \t]|\d{1,9}[.)][ \t]|`{3,}|~{3,}|(?:=+|-+)[ \t]*$|([-*_])(?:[ \t]*\1){2,}[ \t]*$))/m

export const INLINE_CHUNK_TARGET_CHARS = 2048

const isSpace = (ch: string | undefined): boolean =>
  ch === undefined || ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r'

const countRun = (text: string, from: number, ch: string): number => {
  let run = 1
  while (text[from + run] === ch) {
    run += 1
  }
  return run
}

/** Splits a long single paragraph at balanced inline whitespace boundaries so completed prefixes stay cached. */
export function splitStableInlineChunks(block: string): string[] | null {
  if (
    block.length <= INLINE_CHUNK_TARGET_CHARS ||
    LINK_REF_DEF.test(block) ||
    block.includes('|') ||
    block.includes('<') ||
    BLOCK_PREFIX_OR_SETEXT.test(block)
  ) {
    return null
  }
  const chunks: string[] = []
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
      const run = countRun(block, i, '`')
      tick = run
      i += run - 1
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
    if (ch === '[' || ch === ']') {
      brackets += ch === '[' ? 1 : -1
      if (brackets < 0) {
        return null
      }
    } else if (ch === '(' || ch === ')') {
      parens += ch === '(' ? 1 : -1
      if (parens < 0) {
        return null
      }
    } else if (ch === '*' || ch === '_' || ch === '~') {
      const run = countRun(block, i, ch)
      const prev = block[i - 1]
      const next = block[i + run]
      const nonFlanking =
        (isSpace(prev) && isSpace(next)) ||
        (ch === '_' &&
          prev !== undefined &&
          next !== undefined &&
          /[A-Za-z0-9]/.test(prev) &&
          /[A-Za-z0-9]/.test(next))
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
      i - start >= INLINE_CHUNK_TARGET_CHARS &&
      i + 1 < block.length &&
      block[i - 1] !== ' ' &&
      block[i - 1] !== '\n' &&
      block[i + 1] !== ' ' &&
      block[i + 1] !== '\n' &&
      (brackets | parens | starMask | underMask | tilde) === 0
    ) {
      chunks.push(block.slice(start, i))
      start = i + 1
    }
  }
  return chunks.length > 0 ? [...chunks, block.slice(start)] : null
}
