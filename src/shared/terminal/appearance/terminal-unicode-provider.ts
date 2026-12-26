import type { IUnicodeHandling, IUnicodeVersionProvider } from '@xterm/xterm'

export type XtermUnicodeServiceCore = {
  unicodeService?: {
    _providers?: Record<string, IUnicodeVersionProvider>
  }
}

type XtermTerminalWithUnicodeCore = {
  unicode: IUnicodeHandling
  _core?: XtermUnicodeServiceCore
}

const ORCA_UNICODE_VERSION = 'orca-11-zwj'
const UNICODE11_VERSION = '11'
const ZERO_WIDTH_JOINER = 0x200d

// Emoji_Presentation in Unicode 15.1 that xterm's Unicode 11 table measures narrow; capped there because host width tables lag newer emoji.
const POST_UNICODE11_WIDE_EMOJI: readonly (readonly [number, number])[] = [
  [0x1f6d6, 0x1f6d7],
  [0x1f6dc, 0x1f6df],
  [0x1f6fb, 0x1f6fc],
  [0x1f7f0, 0x1f7f0],
  [0x1f90c, 0x1f90c],
  [0x1f972, 0x1f972],
  [0x1f977, 0x1f979],
  [0x1f9a3, 0x1f9a4],
  [0x1f9ab, 0x1f9ad],
  [0x1f9cb, 0x1f9cc],
  [0x1fa74, 0x1fa77],
  [0x1fa7b, 0x1fa7c],
  [0x1fa83, 0x1fa88],
  [0x1fa96, 0x1fabd],
  [0x1fabf, 0x1fac5],
  [0x1face, 0x1fadb],
  [0x1fae0, 0x1fae8],
  [0x1faf0, 0x1faf8]
]
const FIRST_POST_UNICODE11_WIDE_EMOJI = POST_UNICODE11_WIDE_EMOJI[0]![0]
// Not .at(-1): this runs at load in the mobile terminal, whose oldest WebView (Chrome 74) lacks it.
const LAST_POST_UNICODE11_WIDE_EMOJI = Math.max(...POST_UNICODE11_WIDE_EMOJI.map(([, end]) => end))
const POST_UNICODE11_WIDE_EMOJI_MASK = new Uint8Array(
  LAST_POST_UNICODE11_WIDE_EMOJI - FIRST_POST_UNICODE11_WIDE_EMOJI + 1
)
for (const [start, end] of POST_UNICODE11_WIDE_EMOJI) {
  POST_UNICODE11_WIDE_EMOJI_MASK.fill(
    1,
    start - FIRST_POST_UNICODE11_WIDE_EMOJI,
    end - FIRST_POST_UNICODE11_WIDE_EMOJI + 1
  )
}

function isPostUnicode11WideEmoji(codepoint: number): boolean {
  return (
    codepoint >= FIRST_POST_UNICODE11_WIDE_EMOJI &&
    codepoint <= LAST_POST_UNICODE11_WIDE_EMOJI &&
    POST_UNICODE11_WIDE_EMOJI_MASK[codepoint - FIRST_POST_UNICODE11_WIDE_EMOJI] === 1
  )
}

function extractWidth(properties: number): 0 | 1 | 2 {
  return ((properties >> 1) & 3) as 0 | 1 | 2
}

function extractCharKind(properties: number): number {
  return properties >> 3
}

function createProperties(charKind: number, width: 0 | 1 | 2, shouldJoin: boolean): number {
  return ((charKind & 0xffffff) << 3) | ((width & 3) << 1) | (shouldJoin ? 1 : 0)
}

class OrcaUnicodeProvider implements IUnicodeVersionProvider {
  public readonly version = ORCA_UNICODE_VERSION

  public constructor(private readonly baseProvider: IUnicodeVersionProvider) {}

  public wcwidth(codepoint: number): 0 | 1 | 2 {
    return isPostUnicode11WideEmoji(codepoint) ? 2 : this.baseProvider.wcwidth(codepoint)
  }

  public charProperties(codepoint: number, preceding: number): number {
    const precedingWidth = extractWidth(preceding)
    const precedingKind = extractCharKind(preceding)

    if (codepoint === ZERO_WIDTH_JOINER && precedingWidth > 0) {
      return createProperties(ZERO_WIDTH_JOINER, precedingWidth, true)
    }

    if (precedingKind === ZERO_WIDTH_JOINER && precedingWidth > 0 && this.wcwidth(codepoint) > 0) {
      // CLIs budget ZWJ emoji as one wide glyph; Unicode11 otherwise advances for both emoji parts.
      return createProperties(codepoint, precedingWidth, true)
    }

    const properties = this.baseProvider.charProperties(codepoint, preceding)
    return isPostUnicode11WideEmoji(codepoint)
      ? createProperties(extractCharKind(properties), 2, (properties & 1) === 1)
      : properties
  }
}

export function activateOrcaTerminalUnicodeProvider(terminal: XtermTerminalWithUnicodeCore): void {
  const { unicode } = terminal
  if (unicode.activeVersion === ORCA_UNICODE_VERSION) {
    return
  }

  const baseProvider = terminal._core?.unicodeService?._providers?.[UNICODE11_VERSION]
  if (!baseProvider) {
    unicode.activeVersion = UNICODE11_VERSION
    return
  }

  if (!unicode.versions.includes(ORCA_UNICODE_VERSION)) {
    unicode.register(new OrcaUnicodeProvider(baseProvider))
  }
  unicode.activeVersion = ORCA_UNICODE_VERSION
}
