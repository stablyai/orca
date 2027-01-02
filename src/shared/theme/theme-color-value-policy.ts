// Which theme color values Orca paints. A value passes only if it is one hex, named or function
// color laid out as CSS Color 4/5 define it, so nothing in it can resolve differently per element: system colors follow each
// element's color-scheme and forced colors, currentcolor follows text, light-dark() the scheme.
// Anything this grammar does not know fails closed.

const MAX_VALUE_LENGTH = 256
const MAX_GRADIENT_VALUE_LENGTH = 512
const MIN_GRADIENT_STOPS = 2
const MAX_GRADIENT_STOPS = 8

// Channel functions and the slot that holds a hue (an angle), or -1 when none does.
const CHANNEL_FUNCTIONS = new Map([
  ['rgb', -1],
  ['rgba', -1],
  ['hsl', 0],
  ['hsla', 0],
  ['hwb', 0],
  ['lab', -1],
  ['lch', 2],
  ['oklab', -1],
  ['oklch', 2]
])
const COMMA_FUNCTIONS = new Set(['rgb', 'rgba', 'hsl', 'hsla'])

const ANGLE_UNITS = new Set(['deg', 'grad', 'rad', 'turn'])

const PREDEFINED_SPACES = new Set([
  'srgb',
  'srgb-linear',
  'display-p3',
  'display-p3-linear',
  'a98-rgb',
  'prophoto-rgb',
  'rec2020',
  'xyz',
  'xyz-d50',
  'xyz-d65'
])
const POLAR_SPACES = new Set(['hsl', 'hwb', 'lch', 'oklch'])
const MIX_SPACES = new Set([...PREDEFINED_SPACES, ...POLAR_SPACES, 'lab', 'oklab'])
const HUE_METHODS = new Set(['shorter', 'longer', 'increasing', 'decreasing'])
const IN = new Set(['in'])
const HUE = new Set(['hue'])

const NAMED_COLORS = new Set([
  'transparent',
  ...'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen'.split(
    ' '
  )
])

// Whitespace, punctuation, hex, a number with an optional % or unit, or a word with an optional (.
// Why the unit takes digits and dashes: CSS reads 10deg5 as one (invalid) unit, not 10deg then 5.
const TOKEN =
  /[ \t\n\r\f]+|([,/)])|#([0-9a-f]+)(?![0-9a-z-])|([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)(%|[a-z][a-z0-9-]*)?|(-?[a-z][a-z0-9-]*)(\()?/y

// Why ASCII only: CSS keywords are ASCII case-insensitive, and toLowerCase() would fold some
// non-ASCII letters (the Kelvin sign) into ASCII ones the browser never matches.
const PRINTABLE_ASCII = /^[\x20-\x7e\t\n\r\f]*$/

type Token =
  | { kind: 'mark'; mark: string }
  | { kind: 'hex'; digits: string }
  | { kind: 'number'; value: number; unit: string | undefined }
  | { kind: 'word' | 'call'; name: string }

function tokenize(text: string): Token[] | null {
  const tokens: Token[] = []
  let separated = false
  TOKEN.lastIndex = 0
  while (TOKEN.lastIndex < text.length) {
    const match = TOKEN.exec(text)
    if (!match) {
      return null
    }
    const [, punctuation, hex, number, unit, word, opensCall] = match
    if (punctuation === undefined && hex === undefined && number === undefined && !word) {
      separated = true
      continue
    }
    const previous = tokens.at(-1)
    // Why: components need a separator (rgb(1+2+3) is not three channels); a call's ( is one.
    if (
      !punctuation &&
      !separated &&
      previous &&
      previous.kind !== 'mark' &&
      previous.kind !== 'call'
    ) {
      return null
    }
    separated = false
    if (punctuation !== undefined) {
      tokens.push({ kind: 'mark', mark: punctuation })
    } else if (hex !== undefined) {
      tokens.push({ kind: 'hex', digits: hex })
    } else if (number !== undefined) {
      tokens.push({ kind: 'number', value: Number(number), unit })
    } else if (word !== undefined) {
      tokens.push({ kind: opensCall ? 'call' : 'word', name: word })
    }
  }
  return tokens
}

const isMark = (token: Token | undefined, mark: ',' | '/' | ')'): boolean =>
  token?.kind === 'mark' && token.mark === mark

const HORIZONTAL_SIDES = new Set(['left', 'right'])
const VERTICAL_SIDES = new Set(['top', 'bottom'])

const isAngleToken = (token: Token | undefined): boolean =>
  token?.kind === 'number' &&
  Number.isFinite(token.value) &&
  token.unit !== undefined &&
  ANGLE_UNITS.has(token.unit)

const isStopPercentToken = (token: Token | undefined): boolean =>
  token?.kind === 'number' &&
  token.unit === '%' &&
  Number.isFinite(token.value) &&
  token.value >= 0 &&
  token.value <= 100

/** Parses one CSS Color 4/5 color starting at `start`; returns the next index, or -1. */
function parseColorAt(tokens: readonly Token[], start: number): number {
  let at = start
  const take = (mark: ',' | '/' | ')'): boolean => {
    const ok = isMark(tokens[at], mark)
    at += ok ? 1 : 0
    return ok
  }
  const takeWord = (allowed: ReadonlySet<string>): string | null => {
    const token = tokens[at]
    if (token?.kind !== 'word' || !allowed.has(token.name)) {
      return null
    }
    at += 1
    return token.name
  }
  // A channel: a number, a percentage (or an angle in a hue slot), or none (modern syntax only).
  const takeChannel = (hue: boolean, allowNone: boolean): boolean => {
    const token = tokens[at]
    const ok =
      token?.kind === 'number'
        ? Number.isFinite(token.value) &&
          (token.unit === undefined || (hue ? ANGLE_UNITS.has(token.unit) : token.unit === '%'))
        : allowNone && token?.kind === 'word' && token.name === 'none'
    at += ok ? 1 : 0
    return ok
  }
  const takeMixWeight = (): number | null => {
    const token = tokens[at]
    if (
      token?.kind !== 'number' ||
      token.unit !== '%' ||
      !Number.isFinite(token.value) ||
      token.value < 0 ||
      token.value > 100
    ) {
      return null
    }
    at += 1
    return token.value
  }

  function channelFunction(name: string, hueSlot: number): boolean {
    const legacy = COMMA_FUNCTIONS.has(name) && isMark(tokens[at + 1], ',')
    const units: (string | undefined)[] = []
    for (let slot = 0; slot < 3; slot++) {
      const token = tokens[at + (slot > 0 && legacy ? 1 : 0)]
      if ((slot > 0 && legacy && !take(',')) || !takeChannel(slot === hueSlot, !legacy)) {
        return false
      }
      units.push(token?.kind === 'number' ? token.unit : undefined)
    }
    // Why: legacy rgb() takes all numbers or all percentages, legacy hsl() percentages after hue.
    const legacyTyped =
      hueSlot < 0 ? units.every((unit) => unit === units[0]) : units[1] === '%' && units[2] === '%'
    if (legacy && !legacyTyped) {
      return false
    }
    if (legacy ? take(',') : take('/')) {
      return takeChannel(false, !legacy) && take(')')
    }
    return take(')')
  }

  function colorFunction(): boolean {
    if (!takeWord(PREDEFINED_SPACES)) {
      return false
    }
    for (let slot = 0; slot < 3; slot++) {
      if (!takeChannel(false, true)) {
        return false
      }
    }
    return (!take('/') || takeChannel(false, true)) && take(')')
  }

  // color-mix(in <space> [<hue method> hue], <color> [<p>], <color> [<p>]); p may also lead.
  function colorMix(): boolean {
    const space = takeWord(IN) && takeWord(MIX_SPACES)
    if (!space) {
      return false
    }
    if (POLAR_SPACES.has(space) && takeWord(HUE_METHODS) && !takeWord(HUE)) {
      return false
    }
    const weights: number[] = []
    for (let item = 0; item < 2; item++) {
      if (!take(',')) {
        return false
      }
      let weight = takeMixWeight()
      if (!color()) {
        return false
      }
      if (weight === null && tokens[at]?.kind === 'number') {
        weight = takeMixWeight()
        if (weight === null) {
          return false
        }
      }
      if (weight !== null) {
        weights.push(weight)
      }
    }
    // Why: two explicit weights that add up to zero leave nothing to mix.
    return !(weights.length === 2 && weights[0] + weights[1] === 0) && take(')')
  }

  function color(): boolean {
    const token = tokens[at++]
    if (token?.kind === 'hex') {
      return [3, 4, 6, 8].includes(token.digits.length)
    }
    if (token?.kind === 'word') {
      return NAMED_COLORS.has(token.name)
    }
    if (token?.kind !== 'call') {
      return false
    }
    if (token.name === 'color') {
      return colorFunction()
    }
    if (token.name === 'color-mix') {
      return colorMix()
    }
    const hueSlot = CHANNEL_FUNCTIONS.get(token.name)
    return hueSlot !== undefined && channelFunction(token.name, hueSlot)
  }

  return color() ? at : -1
}

/** One color, parsed the way CSS Color 4/5 lays out each form; false on anything else. */
function parsesAsOneColor(tokens: readonly Token[]): boolean {
  return parseColorAt(tokens, 0) === tokens.length
}

function splitTopLevelArgs(tokens: readonly Token[]): Token[][] | null {
  if (tokens.length === 0) {
    return null
  }
  const args: Token[][] = []
  let current: Token[] = []
  let depth = 0
  for (const token of tokens) {
    if (token.kind === 'call') {
      depth += 1
      current.push(token)
    } else if (isMark(token, ')')) {
      depth -= 1
      if (depth < 0) {
        return null
      }
      current.push(token)
    } else if (depth === 0 && isMark(token, ',')) {
      if (current.length === 0) {
        return null
      }
      args.push(current)
      current = []
    } else {
      current.push(token)
    }
  }
  if (depth !== 0 || current.length === 0) {
    return null
  }
  args.push(current)
  return args
}

function isLinearDirection(tokens: readonly Token[]): boolean {
  if (tokens.length === 1) {
    return isAngleToken(tokens[0])
  }
  if (tokens[0]?.kind !== 'word' || tokens[0].name !== 'to') {
    return false
  }
  if (tokens.length === 2) {
    const side = tokens[1]
    return (
      side?.kind === 'word' && (HORIZONTAL_SIDES.has(side.name) || VERTICAL_SIDES.has(side.name))
    )
  }
  if (tokens.length === 3) {
    const first = tokens[1]
    const second = tokens[2]
    if (first?.kind !== 'word' || second?.kind !== 'word') {
      return false
    }
    return (
      (HORIZONTAL_SIDES.has(first.name) && VERTICAL_SIDES.has(second.name)) ||
      (VERTICAL_SIDES.has(first.name) && HORIZONTAL_SIDES.has(second.name))
    )
  }
  return false
}

type PositionKind = 'x' | 'y' | 'center' | 'percent'

function positionKind(token: Token | undefined): PositionKind | null {
  if (isStopPercentToken(token)) {
    return 'percent'
  }
  if (token?.kind !== 'word') {
    return null
  }
  if (token.name === 'center') {
    return 'center'
  }
  if (HORIZONTAL_SIDES.has(token.name)) {
    return 'x'
  }
  if (VERTICAL_SIDES.has(token.name)) {
    return 'y'
  }
  return null
}

function isConicPosition(tokens: readonly Token[]): boolean {
  if (tokens.length === 1) {
    return positionKind(tokens[0]) !== null
  }
  if (tokens.length !== 2) {
    return false
  }
  const first = positionKind(tokens[0])
  const second = positionKind(tokens[1])
  if (!first || !second) {
    return false
  }
  if (first === 'percent' || second === 'percent') {
    return (
      (first === 'x' || first === 'center' || first === 'percent') &&
      (second === 'y' || second === 'center' || second === 'percent')
    )
  }
  return !(first === 'x' && second === 'x') && !(first === 'y' && second === 'y')
}

function isConicPrelude(tokens: readonly Token[]): boolean {
  let at = 0
  const fromToken = tokens[at]
  if (fromToken?.kind === 'word' && fromToken.name === 'from') {
    if (!isAngleToken(tokens[at + 1])) {
      return false
    }
    at += 2
  }
  const atToken = tokens[at]
  if (atToken?.kind === 'word' && atToken.name === 'at') {
    return isConicPosition(tokens.slice(at + 1))
  }
  return at > 0 && at === tokens.length
}

function isGradientColorStop(tokens: readonly Token[]): boolean {
  const afterColor = parseColorAt(tokens, 0)
  if (afterColor < 0) {
    return false
  }
  const positionCount = tokens.length - afterColor
  if (positionCount > 2) {
    return false
  }
  for (let i = afterColor; i < tokens.length; i++) {
    if (!isStopPercentToken(tokens[i])) {
      return false
    }
  }
  return true
}

function parsesAsOneGradient(tokens: readonly Token[]): boolean {
  if (tokens.length < 2) {
    return false
  }
  const head = tokens[0]
  if (
    head?.kind !== 'call' ||
    (head.name !== 'linear-gradient' && head.name !== 'conic-gradient') ||
    !isMark(tokens.at(-1), ')')
  ) {
    return false
  }
  const args = splitTopLevelArgs(tokens.slice(1, -1))
  if (!args) {
    return false
  }
  const hasPrelude =
    head.name === 'linear-gradient' ? isLinearDirection(args[0]) : isConicPrelude(args[0])
  const stops = hasPrelude ? args.slice(1) : args
  return (
    stops.length >= MIN_GRADIENT_STOPS &&
    stops.length <= MAX_GRADIENT_STOPS &&
    stops.every(isGradientColorStop)
  )
}

/** True when the value is one color whose pixels can't depend on where or how it is painted. */
export function isPaintableThemeColorValue(value: string): boolean {
  if (value.length > MAX_VALUE_LENGTH || !PRINTABLE_ASCII.test(value)) {
    return false
  }
  const tokens = tokenize(value.toLowerCase())
  return tokens !== null && parsesAsOneColor(tokens)
}

/** True when the value is one safe linear-gradient() or conic-gradient() with 2–8 fixed color stops. */
export function isPaintableThemeGradientValue(value: string): boolean {
  if (value.length > MAX_GRADIENT_VALUE_LENGTH || !PRINTABLE_ASCII.test(value)) {
    return false
  }
  const tokens = tokenize(value.toLowerCase())
  return tokens !== null && parsesAsOneGradient(tokens)
}

// Why: these characters never appear in a color this grammar accepts, and some (escapes,
// comments, quotes) would let a value smuggle words past a keyword check.
const COLOR_VALUE_CHARACTERS = /^[a-z0-9#.,%/()+\- \t\n\r\f]*$/i

/** Whether the value is shaped like a color at all; the renderer still drops unpaintable ones. */
export function hasThemeColorValueSyntax(value: string): boolean {
  if (value.length > MAX_VALUE_LENGTH || !COLOR_VALUE_CHARACTERS.test(value)) {
    return false
  }
  let depth = 0
  for (const char of value) {
    depth += char === '(' ? 1 : char === ')' ? -1 : 0
    if (depth < 0) {
      return false
    }
  }
  return depth === 0 && !/(?:url|var|env|attr)\(/i.test(value)
}

/** Whether the value is shaped like one linear-gradient() or conic-gradient() call. */
export function hasThemeGradientValueSyntax(value: string): boolean {
  if (value.length > MAX_GRADIENT_VALUE_LENGTH || !COLOR_VALUE_CHARACTERS.test(value)) {
    return false
  }
  const trimmed = value.trim()
  const match = /^(?:linear|conic)-gradient\(/i.exec(trimmed)
  if (!match || !trimmed.endsWith(')')) {
    return false
  }
  let depth = 0
  for (let i = match[0].length - 1; i < trimmed.length; i++) {
    const char = trimmed[i]
    depth += char === '(' ? 1 : char === ')' ? -1 : 0
    if (depth < 0 || (depth === 0 && i < trimmed.length - 1)) {
      return false
    }
  }
  return depth === 0 && !/(?:url|var|env|attr)\(/i.test(trimmed)
}

/** The value when it is paintable, else the fallback; for previews that paint raw theme values. */
export function paintableThemeColorOr(value: string | undefined, fallback: string): string {
  return value !== undefined && isPaintableThemeColorValue(value) ? value : fallback
}
