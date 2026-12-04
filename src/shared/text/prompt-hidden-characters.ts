// Text from outside (paste, drop, quotes) can hide instructions a person reviewing the prompt never sees:
// Unicode tags read as ASCII by models, zero-width runs, bidi overrides. Joiners, marks and variation
// selectors that real text needs stay only where they join something visible, so they cannot form runs.

export type HiddenCharacterKind =
  | 'tag'
  | 'zero-width'
  | 'direction'
  | 'variation-selector'
  | 'control'
  | 'other'

export type HiddenCharacterRemoval = {
  count: number
  kinds: HiddenCharacterKind[]
}

const SUBDIVISION_FLAG = /\u{1F3F4}[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]{2,7}\u{E007F}/uy
// oxlint-disable-next-line no-control-regex -- control characters are what this removes
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u
const TAG = /[\u{E0000}-\u{E007F}]/u
const DIRECTION = /[\u202A-\u202E\u2066-\u2069]/u
const DIRECTION_MARK = /[\u061C\u200E\u200F]/u
const JOINER = /[\u200C\u200D]/u
// oxlint-disable-next-line no-misleading-character-class -- lone joiners are what this removes
const ZERO_WIDTH = /[\u00AD\u034F\u180E\u200B\u2060-\u2064\uFEFF]/u
const VARIATION_SELECTOR = /[\u180B-\u180D\u180F\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/u
const OTHER =
  // oxlint-disable-next-line no-misleading-character-class -- lone invisible marks are what this removes
  /[\u115F\u1160\u17B4\u17B5\u2065\u206A-\u206F\u3164\uFFA0\uFFF0-\uFFFB\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0080}-\u{E00FF}\u{E01F0}-\u{E0FFF}\uD800-\uDFFF]/u
// oxlint-disable-next-line no-misleading-character-class -- VS16 alone before a joiner
const EMOJI = /[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\uFE0F]/u
const NON_ASCII_LETTER = /(?![A-Za-z])[\p{L}\p{M}]/u
const LINE_BREAKS = /\r\n?|[\u2028\u2029]/g

const INVISIBLE = new RegExp(
  [CONTROL, TAG, DIRECTION, DIRECTION_MARK, JOINER, ZERO_WIDTH, VARIATION_SELECTOR, OTHER]
    .map((pattern) => pattern.source)
    .join('|'),
  'u'
)

const invisible = (character: string | undefined): boolean =>
  character !== undefined && INVISIBLE.test(character)

const visible = (character: string | undefined): boolean =>
  character !== undefined && !invisible(character) && !/\s/u.test(character)

function joins(previous: string | undefined, character: string, next: string | undefined) {
  if (character === '\u200D' && EMOJI.test(previous ?? '') && EMOJI.test(next ?? '')) {
    return true
  }
  return NON_ASCII_LETTER.test(previous ?? '') && (next === undefined || !invisible(next))
}

function hiddenKind(
  previous: string | undefined,
  character: string,
  next: string | undefined
): HiddenCharacterKind | null {
  if (CONTROL.test(character)) {
    return 'control'
  }
  if (TAG.test(character)) {
    return 'tag'
  }
  if (DIRECTION.test(character)) {
    return 'direction'
  }
  if (DIRECTION_MARK.test(character)) {
    return invisible(previous) ? 'direction' : null
  }
  if (JOINER.test(character)) {
    return joins(previous, character, next) ? null : 'zero-width'
  }
  if (ZERO_WIDTH.test(character)) {
    return 'zero-width'
  }
  if (VARIATION_SELECTOR.test(character)) {
    return visible(previous) ? null : 'variation-selector'
  }
  return OTHER.test(character) ? 'other' : null
}

/** Removes characters that hide text from the person reading it; `removed` is null when nothing went. */
export function stripHiddenPromptCharacters(raw: string): {
  text: string
  removed: HiddenCharacterRemoval | null
} {
  const normalized = raw.replace(LINE_BREAKS, '\n')
  if (!INVISIBLE.test(normalized)) {
    return { text: normalized, removed: null }
  }
  const characters = Array.from(normalized)
  const kept: string[] = []
  const kinds = new Set<HiddenCharacterKind>()
  let count = 0
  for (let index = 0; index < characters.length; index++) {
    const character = characters[index]!
    if (character === '\u{1F3F4}') {
      SUBDIVISION_FLAG.lastIndex = 0
      const flag = SUBDIVISION_FLAG.exec(characters.slice(index, index + 9).join(''))
      if (flag) {
        kept.push(flag[0])
        index += Array.from(flag[0]).length - 1
        continue
      }
    }
    const kind = hiddenKind(characters[index - 1], character, characters[index + 1])
    if (kind) {
      count++
      kinds.add(kind)
    } else {
      kept.push(character)
    }
  }
  return { text: kept.join(''), removed: count === 0 ? null : { count, kinds: [...kinds] } }
}

const isHighSurrogate = (unit: number): boolean => unit >= 0xd800 && unit <= 0xdbff
const isLowSurrogate = (unit: number): boolean => unit >= 0xdc00 && unit <= 0xdfff

/** `after` with hidden characters stripped from what an edit of `before` put in. One typed character
 *  stays as typed: keyboards type a lone ZWNJ between letters. */
export function stripHiddenCharactersFromEdit(
  before: string,
  after: string
): { text: string; removed: HiddenCharacterRemoval | null } {
  const shorter = Math.min(before.length, after.length)
  let start = 0
  while (start < shorter && before[start] === after[start]) {
    start++
  }
  let end = 0
  while (end < shorter - start && before.at(-1 - end) === after.at(-1 - end)) {
    end++
  }
  // Never split a surrogate pair at either edge of the edit.
  if (start > 0 && isHighSurrogate(after.charCodeAt(start - 1))) {
    start--
  }
  if (end > 0 && isLowSurrogate(after.charCodeAt(after.length - end))) {
    end--
  }
  const inserted = after.slice(start, after.length - end)
  if (Array.from(inserted).length <= 1) {
    return { text: after, removed: null }
  }
  const { text, removed } = stripHiddenPromptCharacters(inserted)
  return { text: `${after.slice(0, start)}${text}${after.slice(after.length - end)}`, removed }
}

/** Adds two removals, as one warning covers several insertions. */
export function mergeHiddenCharacterRemovals(
  a: HiddenCharacterRemoval | null,
  b: HiddenCharacterRemoval | null
): HiddenCharacterRemoval | null {
  if (!a || !b) {
    return a ?? b
  }
  return { count: a.count + b.count, kinds: [...new Set([...a.kinds, ...b.kinds])] }
}

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

function kindLabel(kind: HiddenCharacterKind, t: Translate): string {
  switch (kind) {
    case 'tag':
      return t('nativeChat.hiddenCharacters.kind.tag', 'Unicode tags')
    case 'zero-width':
      return t('nativeChat.hiddenCharacters.kind.zeroWidth', 'zero-width characters')
    case 'direction':
      return t('nativeChat.hiddenCharacters.kind.direction', 'text direction controls')
    case 'variation-selector':
      return t('nativeChat.hiddenCharacters.kind.variationSelector', 'stacked variation selectors')
    case 'control':
      return t('nativeChat.hiddenCharacters.kind.control', 'control characters')
    case 'other':
      return t('nativeChat.hiddenCharacters.kind.other', 'other invisible characters')
  }
}

/** The composer's warning: how many went, what they were, and why they went. */
export function hiddenCharacterRemovalNotice(
  removal: HiddenCharacterRemoval,
  t: Translate
): string {
  const kinds = removal.kinds.map((kind) => kindLabel(kind, t)).join(', ')
  return removal.count === 1
    ? t(
        'nativeChat.hiddenCharacters.removedOne',
        "Removed 1 hidden character ({{kinds}}) from text added to this message. Hidden characters can carry instructions you can't see.",
        { kinds }
      )
    : t(
        'nativeChat.hiddenCharacters.removedMany',
        "Removed {{count}} hidden characters ({{kinds}}) from text added to this message. Hidden characters can carry instructions you can't see.",
        { count: removal.count, kinds }
      )
}
