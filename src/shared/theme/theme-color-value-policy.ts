// Which theme color values Orca paints. A value passes only if it is one hex, named or function
// color laid out as CSS Color 4/5 define it, so nothing in it can resolve differently per element: system colors follow each
// element's color-scheme and forced colors, currentcolor follows text, light-dark() the scheme.
// Anything this grammar does not know fails closed.

const MAX_VALUE_LENGTH = 256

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
const TOKEN =
  /[ \t\n\r\f]+|([,/)])|#([0-9a-f]+)(?![0-9a-z-])|([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)(%|[a-z]+)?|(-?[a-z][a-z0-9-]*)(\()?/y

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
  TOKEN.lastIndex = 0
  while (TOKEN.lastIndex < text.length) {
    const match = TOKEN.exec(text)
    if (!match) {
      return null
    }
    const [, punctuation, hex, number, unit, word, opensCall] = match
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

/** One color, parsed the way CSS Color 4/5 lays out each form; false on anything else. */
function parsesAsOneColor(tokens: readonly Token[]): boolean {
  let at = 0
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
        ? token.unit === undefined || (hue ? ANGLE_UNITS.has(token.unit) : token.unit === '%')
        : allowNone && token?.kind === 'word' && token.name === 'none'
    at += ok ? 1 : 0
    return ok
  }
  const takeMixPercentage = (): boolean => {
    const token = tokens[at]
    const ok =
      token?.kind === 'number' && token.unit === '%' && token.value >= 0 && token.value <= 100
    at += ok ? 1 : 0
    return ok
  }

  function channelFunction(name: string, hueSlot: number): boolean {
    const legacy = COMMA_FUNCTIONS.has(name) && isMark(tokens[at + 1], ',')
    for (let slot = 0; slot < 3; slot++) {
      if ((slot > 0 && legacy && !take(',')) || !takeChannel(slot === hueSlot, !legacy)) {
        return false
      }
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
    for (let item = 0; item < 2; item++) {
      if (!take(',')) {
        return false
      }
      const leading = takeMixPercentage()
      if (!color() || (!leading && tokens[at]?.kind === 'number' && !takeMixPercentage())) {
        return false
      }
    }
    return take(')')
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

  return color() && at === tokens.length
}

/** True when the value is one color whose pixels can't depend on where or how it is painted. */
export function isPaintableThemeColorValue(value: string): boolean {
  if (value.length > MAX_VALUE_LENGTH || !PRINTABLE_ASCII.test(value)) {
    return false
  }
  const tokens = tokenize(value.toLowerCase())
  return tokens !== null && parsesAsOneColor(tokens)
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

/** The value when it is paintable, else the fallback; for previews that paint raw theme values. */
export function paintableThemeColorOr(value: string | undefined, fallback: string): string {
  return value !== undefined && isPaintableThemeColorValue(value) ? value : fallback
}
