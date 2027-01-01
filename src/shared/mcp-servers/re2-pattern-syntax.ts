// Linear mirror of Go regexp/syntax's parse errors (Perl flags), which Antigravity uses to validate
// tool schema `pattern`s. Inverted class ranges (ECMAScript rejects them too) and program size/height
// limits are not checked.

const MAX_REPEAT = 1000
const PERL_CLASS_ESCAPES = 'dDsSwW'
const TOP_LEVEL_ESCAPES = `AbBz${PERL_CLASS_ESCAPES}`
const C_ESCAPES = 'afnrtv'
const GROUP_FLAGS = 'imsU'
const HEX_DIGITS = /^[\dA-Fa-f]+$/
const CAPTURE_NAME = /^\w+$/
const PRINTABLE_ASCII = /^[ -~]*$/

/** Go regexp/syntax's canonicalName: drops `_`, `-` and spaces, then upper-cases only the first letter. */
function canonicalClassName(name: string): string {
  const compact = name.replace(/[-_ ]/g, '')
  return compact.charAt(0).toUpperCase() + compact.slice(1).toLowerCase()
}

// Go 1.25+ `\p` lookup (agy ships Go 1.28, Unicode 17 tables): unicode.Categories, CategoryAliases and
// Scripts from Go 1.27, plus Any, Assigned and ASCII, matched by Go's canonicalName.
const UNICODE_CLASS_NAMES = new Set(
  `Any Assigned ASCII C Cc Cf Cn Co Cs L LC Ll Lm Lo Lt Lu M Mc Me Mn N Nd Nl No P Pc Pd Pe Pf Pi
  Po Ps S Sc Sk Sm So Z Zl Zp Zs Cased_Letter Close_Punctuation Combining_Mark
  Connector_Punctuation Control Currency_Symbol Dash_Punctuation Decimal_Number Enclosing_Mark
  Final_Punctuation Format Initial_Punctuation Letter Letter_Number Line_Separator
  Lowercase_Letter Mark Math_Symbol Modifier_Letter Modifier_Symbol Nonspacing_Mark Number
  Open_Punctuation Other Other_Letter Other_Number Other_Punctuation Other_Symbol
  Paragraph_Separator Private_Use Punctuation Separator Space_Separator Spacing_Mark Surrogate
  Symbol Titlecase_Letter Unassigned Uppercase_Letter cntrl digit punct Adlam Ahom
  Anatolian_Hieroglyphs Arabic Armenian Avestan Balinese Bamum Bassa_Vah Batak Bengali Beria_Erfe
  Bhaiksuki Bopomofo Brahmi Braille Buginese Buhid Canadian_Aboriginal Carian Caucasian_Albanian
  Chakma Cham Cherokee Chorasmian Common Coptic Cuneiform Cypriot Cypro_Minoan Cyrillic Deseret
  Devanagari Dives_Akuru Dogra Duployan Egyptian_Hieroglyphs Elbasan Elymaic Ethiopic Garay
  Georgian Glagolitic Gothic Grantha Greek Gujarati Gunjala_Gondi Gurmukhi Gurung_Khema Han Hangul
  Hanifi_Rohingya Hanunoo Hatran Hebrew Hiragana Imperial_Aramaic Inherited Inscriptional_Pahlavi
  Inscriptional_Parthian Javanese Kaithi Kannada Katakana Kawi Kayah_Li Kharoshthi
  Khitan_Small_Script Khmer Khojki Khudawadi Kirat_Rai Lao Latin Lepcha Limbu Linear_A Linear_B
  Lisu Lycian Lydian Mahajani Makasar Malayalam Mandaic Manichaean Marchen Masaram_Gondi
  Medefaidrin Meetei_Mayek Mende_Kikakui Meroitic_Cursive Meroitic_Hieroglyphs Miao Modi Mongolian
  Mro Multani Myanmar Nabataean Nag_Mundari Nandinagari New_Tai_Lue Newa Nko Nushu
  Nyiakeng_Puachue_Hmong Ogham Ol_Chiki Ol_Onal Old_Hungarian Old_Italic Old_North_Arabian
  Old_Permic Old_Persian Old_Sogdian Old_South_Arabian Old_Turkic Old_Uyghur Oriya Osage Osmanya
  Pahawh_Hmong Palmyrene Pau_Cin_Hau Phags_Pa Phoenician Psalter_Pahlavi Rejang Runic Samaritan
  Saurashtra Sharada Shavian Siddham Sidetic SignWriting Sinhala Sogdian Sora_Sompeng Soyombo
  Sundanese Sunuwar Syloti_Nagri Syriac Tagalog Tagbanwa Tai_Le Tai_Tham Tai_Viet Tai_Yo Takri
  Tamil Tangsa Tangut Telugu Thaana Thai Tibetan Tifinagh Tirhuta Todhri Tolong_Siki Toto
  Tulu_Tigalari Ugaritic Vai Vithkuqi Wancho Warang_Citi Yezidi Yi Zanabazar_Square`
    .split(/\s+/)
    .map(canonicalClassName)
)
const POSIX_CLASS_NAMES = new Set(
  'alnum alpha ascii blank cntrl digit graph lower print punct space upper word xdigit'.split(' ')
)

const isDigit = (c: string | undefined): boolean => c !== undefined && c >= '0' && c <= '9'
const isOctal = (c: string | undefined): boolean => c !== undefined && c >= '0' && c <= '7'
const isAsciiAlnum = (c: string): boolean =>
  isDigit(c) || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')

/** Index after the escape whose letter is at `i` (just past `\`), or -1 when Go rejects it. */
function skipEscape(s: string, i: number): number {
  const c = s[i]
  if (c === undefined) {
    return -1
  }
  if ((c.charCodeAt(0) < 0x80 && !isAsciiAlnum(c)) || C_ESCAPES.includes(c)) {
    return i + 1
  }
  if (c === '0' || (c >= '1' && c <= '7' && isOctal(s[i + 1]))) {
    let end = i + 1
    while (end < i + 3 && isOctal(s[end])) {
      end += 1
    }
    return end
  }
  if (c !== 'x') {
    return -1
  }
  if (s[i + 1] !== '{') {
    return HEX_DIGITS.test(s.slice(i + 1, i + 3)) && i + 3 <= s.length ? i + 3 : -1
  }
  const close = s.indexOf('}', i + 2)
  const hex = close === -1 ? '' : s.slice(i + 2, close)
  return HEX_DIGITS.test(hex) && Number.parseInt(hex, 16) <= 0x10ffff ? close + 1 : -1
}

// Most names are already canonical. Non-ASCII names never match in Go, so the ASCII check keeps JS
// case mapping (e.g. U+212A -> k) out.
const isUnicodeClassName = (name: string): boolean =>
  UNICODE_CLASS_NAMES.has(name) ||
  (PRINTABLE_ASCII.test(name) && UNICODE_CLASS_NAMES.has(canonicalClassName(name)))

/** Index after `\p`/`\P` whose name starts at `i`, or -1 when Go has no such class. */
function skipUnicodeClass(s: string, i: number): number {
  if (s[i] !== '{') {
    return i < s.length && isUnicodeClassName(s[i]!) ? i + 1 : -1
  }
  const close = s.indexOf('}', i + 1)
  const name = s.slice(s[i + 1] === '^' ? i + 2 : i + 1, close)
  return close !== -1 && isUnicodeClassName(name) ? close + 1 : -1
}

const skipClassChar = (s: string, at: number): number =>
  s[at] === '\\' ? skipEscape(s, at + 1) : at < s.length ? at + 1 : -1

/**
 * Index after the class whose body starts at `i` (just past `[`), or -1 when Go rejects it.
 * `lastPosixClose` (last `:]` in `s`) keeps `[:` lookups linear: past it Go reads `[:` as literals.
 */
function skipClass(s: string, i: number, lastPosixClose: number): number {
  let at = s[i] === '^' ? i + 1 : i
  let first = true
  while (at >= 0 && at < s.length && (s[at] !== ']' || first)) {
    first = false
    const posixClose =
      s[at] === '[' && s[at + 1] === ':' && at + 2 <= lastPosixClose ? s.indexOf(':]', at + 2) : -1
    if (posixClose !== -1) {
      const name = s.slice(s[at + 2] === '^' ? at + 3 : at + 2, posixClose)
      at = POSIX_CLASS_NAMES.has(name) ? posixClose + 2 : -1
      continue
    }
    const escaped = s[at] === '\\' ? s[at + 1] : undefined
    if (escaped === 'p' || escaped === 'P') {
      at = skipUnicodeClass(s, at + 2)
    } else if (escaped !== undefined && PERL_CLASS_ESCAPES.includes(escaped)) {
      at += 2
    } else {
      at = skipClassChar(s, at)
      if (at >= 0 && s[at] === '-' && at + 1 < s.length && s[at + 1] !== ']') {
        at = skipClassChar(s, at + 1)
      }
    }
  }
  return at >= 0 && at < s.length ? at + 1 : -1
}

/** Index after a `(?` group prefix starting at `i` and whether it opens a group; null when invalid. */
function skipGroupPrefix(s: string, i: number): { end: number; opens: boolean } | null {
  const nameStart = s[i] === '<' ? i + 1 : s[i] === 'P' && s[i + 1] === '<' ? i + 2 : -1
  if (nameStart >= 0 && nameStart < s.length) {
    const close = s.indexOf('>', nameStart)
    return close !== -1 && CAPTURE_NAME.test(s.slice(nameStart, close))
      ? { end: close + 1, opens: true }
      : null
  }
  let negated = false
  let sawFlag = false
  for (let at = i; at < s.length; at += 1) {
    const c = s[at]!
    if (GROUP_FLAGS.includes(c)) {
      sawFlag = true
    } else if (c === '-' && !negated) {
      negated = true
      sawFlag = false
    } else if ((c === ':' || c === ')') && (!negated || sawFlag)) {
      return { end: at + 1, opens: c === ':' }
    } else {
      return null
    }
  }
  return null
}

/** End of the decimal at `at` (no leading zeros, like Go's parseInt), or -1. */
function skipInt(s: string, at: number): number {
  if (!isDigit(s[at]) || (s[at] === '0' && isDigit(s[at + 1]))) {
    return -1
  }
  while (isDigit(s[at])) {
    at += 1
  }
  return at
}

/** `{min}`, `{min,}` or `{min,max}` at `i` like Go's parseRepeat (max -1 = unbounded); null when `{` is literal. */
function readRepeat(s: string, i: number): { min: number; max: number; end: number } | null {
  const minEnd = skipInt(s, i + 1)
  if (minEnd === -1 || (s[minEnd] !== '}' && s[minEnd] !== ',')) {
    return null
  }
  const min = Number(s.slice(i + 1, minEnd))
  if (s[minEnd] === '}') {
    return { min, max: min, end: minEnd + 1 }
  }
  if (s[minEnd + 1] === '}') {
    return { min, max: -1, end: minEnd + 2 }
  }
  const maxEnd = skipInt(s, minEnd + 1)
  return maxEnd !== -1 && s[maxEnd] === '}'
    ? { min, max: Number(s.slice(minEnd + 1, maxEnd)), end: maxEnd + 1 }
    : null
}

/** Weight of an operand of weight `weight` repeated `min` to `max` times, or -1 when Go refuses it. */
function repeatedWeight(weight: number, min: number, max: number): number {
  if (min > MAX_REPEAT || max > MAX_REPEAT || (max >= 0 && min > max)) {
    return -1
  }
  const repeated = max === 0 ? 1 : weight * Math.max(max < 0 ? min : max, 1)
  return repeated > MAX_REPEAT ? -1 : repeated
}

/** Index after the `\Q…\E` literal at `i`; without `\E` it runs to the end. */
function skipQuoted(s: string, i: number): number {
  const close = s.indexOf('\\E', i + 2)
  return close === -1 ? s.length : close + 2
}

/** Index after the escape, class or plain character at `i`, or -1 when Go rejects it. */
function skipOperand(s: string, i: number, lastPosixClose: number): number {
  if (s[i] === '[') {
    return skipClass(s, i + 1, lastPosixClose)
  }
  if (s[i] !== '\\') {
    return i + 1
  }
  const escaped = s[i + 1]
  if (escaped !== undefined && TOP_LEVEL_ESCAPES.includes(escaped)) {
    return i + 2
  }
  return escaped === 'p' || escaped === 'P' ? skipUnicodeClass(s, i + 2) : skipEscape(s, i + 1)
}

/** Whether Go's `regexp.Compile` (RE2 syntax) accepts `s`; false for lookarounds, backreferences and the like. */
export function isRe2CompatiblePattern(s: string): boolean {
  // Weight = product of nested `{n,m}` bounds, which Go caps at 1000 (repeatIsValid). `last` is the
  // weight of the operand a repeat would apply to (0 = none), `done` the max over earlier operands.
  const enclosing: number[] = []
  const lastPosixClose = s.lastIndexOf(':]')
  let done = 0
  let last = 0
  let afterRepeat = false
  let i = 0
  while (i < s.length) {
    const c = s[i]!
    const repeat = c === '{' ? readRepeat(s, i) : null
    if (repeat !== null || c === '*' || c === '+' || c === '?') {
      if (last === 0 || afterRepeat) {
        return false
      }
      let end = i + 1
      if (repeat !== null) {
        last = repeatedWeight(last, repeat.min, repeat.max)
        if (last < 0) {
          return false
        }
        end = repeat.end
      }
      i = s[end] === '?' ? end + 1 : end
      afterRepeat = true
      continue
    }
    afterRepeat = false
    if (c === '(') {
      const prefix = s[i + 1] === '?' ? skipGroupPrefix(s, i + 2) : { end: i + 1, opens: true }
      if (prefix === null) {
        return false
      }
      if (prefix.opens) {
        enclosing.push(Math.max(done, last))
        done = 0
        last = 0
      }
      i = prefix.end
      continue
    }
    if (c === ')') {
      const outer = enclosing.pop()
      if (outer === undefined) {
        return false
      }
      last = Math.max(done, last, 1)
      done = outer
      i += 1
      continue
    }
    if (c === '|') {
      done = Math.max(done, last)
      last = 0
      i += 1
      continue
    }
    const quoted = c === '\\' && s[i + 1] === 'Q'
    const next = quoted ? skipQuoted(s, i) : skipOperand(s, i, lastPosixClose)
    // An empty quote leaves nothing to repeat.
    if (quoted && (i + 2 === s.length || s.startsWith('\\E', i + 2))) {
      i = next
      continue
    }
    if (next < 0) {
      return false
    }
    done = Math.max(done, last)
    last = 1
    i = next
  }
  return enclosing.length === 0
}
