import type { GlobalSettings } from '#shared/settings/global-settings-types'

type TerminalCursorStyleSettings = Pick<
  GlobalSettings,
  'terminalCursorStyle' | 'terminalCursorStyleDefaultedToBlock'
>

function isTerminalCursorStyle(value: unknown): value is GlobalSettings['terminalCursorStyle'] {
  return value === 'bar' || value === 'block' || value === 'underline'
}

export function normalizeTerminalCursorStyleDefault(
  settings: Partial<TerminalCursorStyleSettings> | undefined,
  options: { preserveExplicitValue?: boolean } = {}
): TerminalCursorStyleSettings {
  const defaultedToBlock =
    settings?.terminalCursorStyleDefaultedToBlock === true || options.preserveExplicitValue === true
  const cursorStyle = settings?.terminalCursorStyle

  return {
    // Migrate the inherited bar default once, preserving other valid styles.
    terminalCursorStyle:
      isTerminalCursorStyle(cursorStyle) && (cursorStyle !== 'bar' || defaultedToBlock)
        ? cursorStyle
        : 'block',
    terminalCursorStyleDefaultedToBlock: true
  }
}
