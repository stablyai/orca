export type ScannedJsonObject = {
  keys: string[]
  incompleteKey?: string
  stringValues: Map<string, string>
  numberValues: Map<string, number>
  nestedObjects: Map<string, ScannedJsonObject>
}

const TRACKED_NESTED_KEYS = new Set(['approval', 'orchestration', 'worker'])

function unescapeJsonKey(raw: string): string {
  if (!raw.includes('\\')) {
    return raw
  }
  try {
    const parsed: unknown = JSON.parse(`"${raw}"`)
    return typeof parsed === 'string' ? parsed : raw
  } catch {
    return raw
  }
}

function skipWhitespace(raw: string, index: number): number {
  while (index < raw.length && /\s/.test(raw[index]!)) {
    index += 1
  }
  return index
}

function scanJsonString(raw: string, quoteIndex: number): { end: number; closed: boolean } {
  let i = quoteIndex + 1
  let escaped = false
  while (i < raw.length) {
    const c = raw[i]!
    if (escaped) {
      escaped = false
    } else if (c === '\\') {
      escaped = true
    } else if (c === '"') {
      return { end: i, closed: true }
    }
    i += 1
  }
  return { end: raw.length, closed: false }
}

/** Single-pass summary of a possibly truncated JSON object, including any unclosed trailing key. */
export function scanJsonObjectSummary(raw: string, startIndex = 0): ScannedJsonObject {
  const result: ScannedJsonObject = {
    keys: [],
    stringValues: new Map(),
    numberValues: new Map(),
    nestedObjects: new Map()
  }
  let depth = 0
  let expectKey = true
  let currentKey: string | undefined
  let i = startIndex + 1
  while (i < raw.length) {
    i = skipWhitespace(raw, i)
    if (i >= raw.length) {
      break
    }
    const ch = raw[i]!
    if (depth === 0 && expectKey) {
      if (ch !== '"') {
        break
      }
      const str = scanJsonString(raw, i)
      const decoded = unescapeJsonKey(raw.slice(i + 1, str.end))
      if (!str.closed) {
        result.incompleteKey = decoded
        break
      }
      const colon = skipWhitespace(raw, str.end + 1)
      if (colon >= raw.length || raw[colon] !== ':') {
        result.incompleteKey = decoded
        break
      }
      result.keys.push(decoded)
      currentKey = decoded
      expectKey = false
      i = colon + 1
      continue
    }
    if (depth === 0 && currentKey !== undefined) {
      if (ch === '"') {
        const str = scanJsonString(raw, i)
        if (!str.closed) {
          break
        }
        result.stringValues.set(currentKey, unescapeJsonKey(raw.slice(i + 1, str.end)))
        i = str.end + 1
        currentKey = undefined
        continue
      }
      if (ch === '{') {
        if (TRACKED_NESTED_KEYS.has(currentKey)) {
          result.nestedObjects.set(currentKey, scanJsonObjectSummary(raw, i))
        }
        depth += 1
        currentKey = undefined
        i += 1
        continue
      }
      if (ch === '[') {
        depth += 1
        currentKey = undefined
        i += 1
        continue
      }
      const numMatch = /^-?\d+(?:\.\d+)?/.exec(raw.slice(i))
      if (numMatch) {
        result.numberValues.set(currentKey, Number(numMatch[0]))
        i += numMatch[0].length
        currentKey = undefined
        continue
      }
      currentKey = undefined
    }
    if (ch === '"') {
      const str = scanJsonString(raw, i)
      i = str.closed ? str.end + 1 : raw.length
      continue
    }
    if (ch === '{' || ch === '[') {
      depth += 1
    } else if (ch === '}' || ch === ']') {
      if (depth === 0) {
        break
      }
      depth -= 1
    } else if (ch === ',' && depth === 0) {
      expectKey = true
      currentKey = undefined
    }
    i += 1
  }
  return result
}
