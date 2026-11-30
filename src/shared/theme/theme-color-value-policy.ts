// Which theme color values Orca paints. A value passes only if it is built from hex, numbers and
// the words below, so nothing in it can resolve differently per element: system colors follow each
// element's color-scheme and forced colors, currentcolor follows text, light-dark() the scheme.
// Anything this grammar does not know fails closed.

const MAX_VALUE_LENGTH = 256

const COLOR_FUNCTIONS = new Set([
  'rgb',
  'rgba',
  'hsl',
  'hsla',
  'hwb',
  'lab',
  'lch',
  'oklab',
  'oklch',
  'color',
  'color-mix'
])

const ANGLE_UNITS = new Set(['deg', 'grad', 'rad', 'turn'])

const COLOR_WORDS = new Set([
  'none',
  'transparent',
  // color-mix() and color() spaces and hue methods
  'in',
  'srgb',
  'srgb-linear',
  'display-p3',
  'a98-rgb',
  'prophoto-rgb',
  'rec2020',
  'xyz',
  'xyz-d50',
  'xyz-d65',
  'hsl',
  'hwb',
  'lab',
  'lch',
  'oklab',
  'oklch',
  'shorter',
  'longer',
  'increasing',
  'decreasing',
  'hue',
  // CSS named colors
  ...'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen'.split(
    ' '
  )
])

// Whitespace, punctuation, hex, a number with an optional % or unit, or a word with an optional (.
const TOKEN =
  /[ \t\n\r\f]+|[,/)]|#([0-9a-f]+)(?![0-9a-z-])|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?(%|[a-z]+)?|(-?[a-z][a-z0-9-]*)(\()?/y

// Why ASCII only: CSS keywords are ASCII case-insensitive, and toLowerCase() would fold some
// non-ASCII letters (the Kelvin sign) into ASCII ones the browser never matches.
const PRINTABLE_ASCII = /^[\x20-\x7e\t\n\r\f]*$/

/** True when the value is a color whose pixels can't depend on where or how it is painted. */
export function isPaintableThemeColorValue(value: string): boolean {
  if (value.length > MAX_VALUE_LENGTH || !PRINTABLE_ASCII.test(value)) {
    return false
  }
  const text = value.toLowerCase()
  let depth = 0
  let sawColor = false
  TOKEN.lastIndex = 0
  while (TOKEN.lastIndex < text.length) {
    const match = TOKEN.exec(text)
    if (!match) {
      return false
    }
    const [token, hex, unit, word, call] = match
    if (hex !== undefined) {
      if (![3, 4, 6, 8].includes(hex.length)) {
        return false
      }
      sawColor = true
    } else if (unit !== undefined) {
      if (unit !== '%' && !ANGLE_UNITS.has(unit)) {
        return false
      }
    } else if (word !== undefined) {
      if (call) {
        if (!COLOR_FUNCTIONS.has(word)) {
          return false
        }
        depth += 1
      } else if (!COLOR_WORDS.has(word)) {
        return false
      }
      sawColor = true
    } else if (token === ')') {
      depth -= 1
      if (depth < 0) {
        return false
      }
    }
  }
  return depth === 0 && sawColor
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
