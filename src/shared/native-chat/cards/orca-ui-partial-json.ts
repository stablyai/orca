// JSON that may still be streaming: the value parsed so far, with every container the text cut off
// inside marked incomplete. A cut-off string, number or literal is left out, since it can still change.

export type OrcaUiPartialJson =
  | { kind: 'complete'; value: unknown }
  | { kind: 'partial'; value: unknown; incomplete: ReadonlySet<object> }
  | { kind: 'empty' }
  | { kind: 'error'; message: string; offset: number }

class JsonSyntaxError extends Error {
  constructor(
    message: string,
    readonly offset: number
  ) {
    super(message)
  }
}

const END = Symbol('end-of-input')
type Parsed = unknown | typeof END

/** Parses text that may end anywhere. Deep nesting is refused so a hostile block can't overflow the stack. */
export function parseOrcaUiPartialJson(text: string, maxDepth = 64): OrcaUiPartialJson {
  if (text.trim().length === 0) {
    return { kind: 'empty' }
  }
  const incomplete = new Set<object>()
  let index = 0

  const fail = (message: string): never => {
    throw new JsonSyntaxError(message, index)
  }
  const skipSpace = (): void => {
    while (index < text.length && /[ \t\n\r]/.test(text[index])) {
      index += 1
    }
  }

  const parseString = (): Parsed => {
    index += 1
    let out = ''
    while (index < text.length) {
      const char = text[index]
      if (char === '"') {
        index += 1
        return out
      }
      if (char === '\\') {
        const escape = text[index + 1]
        if (escape === undefined) {
          return END
        }
        if (escape === 'u') {
          const hex = text.slice(index + 2, index + 6)
          if (hex.length < 4) {
            return /^[0-9a-fA-F]*$/.test(hex) ? END : fail('Bad unicode escape')
          }
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            fail('Bad unicode escape')
          }
          out += String.fromCharCode(Number.parseInt(hex, 16))
          index += 6
          continue
        }
        const simple: Record<string, string> = {
          '"': '"',
          '\\': '\\',
          '/': '/',
          b: '\b',
          f: '\f',
          n: '\n',
          r: '\r',
          t: '\t'
        }
        if (!(escape in simple)) {
          fail('Bad escape')
        }
        out += simple[escape]
        index += 2
        continue
      }
      if (char.charCodeAt(0) < 0x20) {
        fail('Control character in string')
      }
      out += char
      index += 1
    }
    return END
  }

  const parseNumber = (): Parsed => {
    const match = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(text.slice(index))
    const raw = match?.[0] ?? ''
    const end = index + raw.length
    // A number touching the end of the text can still grow.
    if (end >= text.length) {
      return /^-?[0-9.eE+-]*$/.test(text.slice(index)) ? END : fail('Bad number')
    }
    if (raw.length === 0 || raw === '-') {
      fail('Bad number')
    }
    index = end
    return Number(raw)
  }

  const parseLiteral = (): Parsed => {
    for (const [word, value] of [
      ['true', true],
      ['false', false],
      ['null', null]
    ] as const) {
      const rest = text.slice(index, index + word.length)
      if (rest === word) {
        index += word.length
        return value
      }
      if (index + rest.length >= text.length && word.startsWith(rest)) {
        return END
      }
    }
    return fail('Unexpected character')
  }

  const parseValue = (depth: number): Parsed => {
    skipSpace()
    if (index >= text.length) {
      return END
    }
    if (depth > maxDepth) {
      fail('Nested too deeply')
    }
    const char = text[index]
    if (char === '{') {
      return parseObject(depth)
    }
    if (char === '[') {
      return parseArray(depth)
    }
    if (char === '"') {
      return parseString()
    }
    if (char === '-' || (char >= '0' && char <= '9')) {
      return parseNumber()
    }
    return parseLiteral()
  }

  const parseArray = (depth: number): unknown[] => {
    index += 1
    const out: unknown[] = []
    skipSpace()
    if (text[index] === ']') {
      index += 1
      return out
    }
    while (true) {
      const value = parseValue(depth + 1)
      if (value === END) {
        incomplete.add(out)
        return out
      }
      out.push(value)
      skipSpace()
      if (index >= text.length) {
        incomplete.add(out)
        return out
      }
      if (text[index] === ',') {
        index += 1
        continue
      }
      if (text[index] === ']') {
        index += 1
        return out
      }
      fail("Expected ',' or ']'")
    }
  }

  const parseObject = (depth: number): Record<string, unknown> => {
    index += 1
    const out: Record<string, unknown> = {}
    skipSpace()
    if (text[index] === '}') {
      index += 1
      return out
    }
    while (true) {
      skipSpace()
      if (index >= text.length) {
        incomplete.add(out)
        return out
      }
      if (text[index] !== '"') {
        fail('Expected a property name')
      }
      const key = parseString()
      skipSpace()
      if (key === END || index >= text.length) {
        incomplete.add(out)
        return out
      }
      if (text[index] !== ':') {
        fail("Expected ':'")
      }
      index += 1
      const value = parseValue(depth + 1)
      if (value === END) {
        incomplete.add(out)
        return out
      }
      Object.defineProperty(out, key as string, {
        value,
        enumerable: true,
        writable: true,
        configurable: true
      })
      skipSpace()
      if (index >= text.length) {
        incomplete.add(out)
        return out
      }
      if (text[index] === ',') {
        index += 1
        continue
      }
      if (text[index] === '}') {
        index += 1
        return out
      }
      fail("Expected ',' or '}'")
    }
  }

  try {
    const value = parseValue(0)
    if (value === END) {
      return { kind: 'empty' }
    }
    skipSpace()
    if (index < text.length) {
      fail('Unexpected text after the JSON value')
    }
    return incomplete.size === 0
      ? { kind: 'complete', value }
      : { kind: 'partial', value, incomplete }
  } catch (error) {
    if (error instanceof JsonSyntaxError) {
      return { kind: 'error', message: error.message, offset: error.offset }
    }
    throw error
  }
}
