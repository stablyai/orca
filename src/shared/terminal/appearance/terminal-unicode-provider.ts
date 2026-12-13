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
const FIRST_EMOJI_PRESENTATION = 0x231a
const REGIONAL_INDICATOR_START = 0x1f1e6
const REGIONAL_INDICATOR_END = 0x1f1ff
const EMOJI_PRESENTATION = /\p{Emoji_Presentation}/u

// Why: Unicode 11 tables predate emoji like U+1FAE8 (🫨), so xterm counts them as one cell while shells and TUIs budget two.
function isPostUnicode11WideEmoji(codepoint: number): boolean {
  return (
    codepoint >= FIRST_EMOJI_PRESENTATION &&
    !(codepoint >= REGIONAL_INDICATOR_START && codepoint <= REGIONAL_INDICATOR_END) &&
    EMOJI_PRESENTATION.test(String.fromCodePoint(codepoint))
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
    const width = this.baseProvider.wcwidth(codepoint)
    return width === 1 && isPostUnicode11WideEmoji(codepoint) ? 2 : width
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
    if (extractWidth(properties) === 1 && this.wcwidth(codepoint) === 2) {
      return createProperties(0, 2, false)
    }
    return properties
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
