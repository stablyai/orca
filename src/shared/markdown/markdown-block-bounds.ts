import type { Code, Construct, State } from 'micromark-util-types'
import { isBase64 } from './markdown-link-destination-scan'
const MAX_CONTAINER_DEPTH = 32
const MAX_TABLE_ROW_CHARS = 16_384
const MAX_TABLE_COLUMNS = 256
const DATA_IMG_TAG = 'data:image/'
const B64_TAG = 'base64,'
// Strictly O(n): every valid GFM table delimiter row pairs a '-' run with '|' or ':' on the same line.
export function hasGfmTableDelimiterHint(doc: string): boolean {
  for (let i = doc.indexOf('-'); i !== -1; i = doc.indexOf('-', i)) {
    let end = i + 1
    while (doc.charCodeAt(end) === 45) {
      end++
    }
    if (doc.charCodeAt(i - 1) === 58 || doc.charCodeAt(end) === 58) {
      return true
    }
    let left = i - 1
    while (doc.charCodeAt(left) === 32 || doc.charCodeAt(left) === 9) {
      left--
    }
    while (doc.charCodeAt(end) === 32 || doc.charCodeAt(end) === 9) {
      end++
    }
    if (doc.charCodeAt(left) === 124 || doc.charCodeAt(end) === 124) {
      return true
    }
    i = end
  }
  return false
}
// 0..10: "data:image/", 11: mime/params until ';', 12..18: "base64,", 19: skip base64 payload chars.
function nextDataImgState(s: number, c: number): number {
  const lc = c | 32
  if (s < 11) {
    return lc === DATA_IMG_TAG.charCodeAt(s) ? s + 1 : lc === 100 ? 1 : 0
  }
  const paramChar = isBase64(c) || c === 46 || c === 45 || c === 95
  if (s === 11) {
    return c === 59 ? 12 : paramChar ? 11 : 0
  }
  return s < 19 ? (lc === B64_TAG.charCodeAt(s - 12) ? s + 1 : paramChar ? 11 : 0) : 0
}
export function wrapTableConstruct(orig: Construct): Construct {
  return {
    ...orig,
    tokenize(effects, ok, nok) {
      let settled = false
      const doneOk: State = (code) => ((settled = true), ok(code))
      const doneNok: State = (code) => ((settled = true), nok(code))
      let current: State = orig.tokenize.call(this, effects, doneOk, doneNok)
      let chars = 0
      let pipes = 0
      let escaped = false
      let dataIdx = 0
      const step: State = (code: Code) => {
        if (code === -5 || code === -4 || code === -3) {
          chars = pipes = dataIdx = 0
          escaped = false
        } else {
          const c = code ?? -1
          if (dataIdx === 19 && isBase64(c)) {
            escaped = false
          } else {
            dataIdx = nextDataImgState(dataIdx === 19 ? 0 : dataIdx, c)
            const wasEscaped = escaped
            escaped = !wasEscaped && c === 92
            pipes += !wasEscaped && c === 124 ? 1 : 0
            if (++chars > MAX_TABLE_ROW_CHARS || pipes > MAX_TABLE_COLUMNS) {
              return doneNok(code)
            }
          }
        }
        const next = current(code)
        if (settled || !next || next === doneOk || next === doneNok) {
          return next
        }
        current = next
        return step
      }
      return step
    }
  }
}
export function wrapContainerConstruct(orig: Construct, open: number[]): Construct {
  // Drop entries whose tokens were rolled back by micromark's effects.check() lookahead.
  const syncDepth = (len: number): number => {
    while (open.length > 0 && (open.at(-1) ?? 0) >= len) {
      open.pop()
    }
    return open.length
  }
  return {
    ...orig,
    tokenize(effects, ok, nok) {
      if (syncDepth(this.events.length) >= MAX_CONTAINER_DEPTH) {
        return nok
      }
      const at = this.events.length
      return orig.tokenize.call(this, effects, (code) => (open.push(at), ok(code)), nok)
    },
    exit(effects) {
      syncDepth(this.events.length)
      open.pop()
      return orig.exit!.call(this, effects)
    }
  }
}
