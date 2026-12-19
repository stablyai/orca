export type KeyboardLayoutKeyCharacters = {
  unmodified: string | null
  shifted: string | null
}

export type KeyboardLayoutKeyMap = Readonly<Record<string, KeyboardLayoutKeyCharacters>>

export type KeyboardLayoutSnapshot = {
  inputSourceId: string | null
  layoutSourceId?: string | null
  keyCharacters: Record<string, KeyboardLayoutKeyCharacters>
}

type KeyboardLayoutKeyMapReader = () => KeyboardLayoutKeyMap | null

let defaultKeyboardLayoutKeyMapReader: KeyboardLayoutKeyMapReader | null = null

export function setDefaultKeyboardLayoutKeyMapReader(
  reader: KeyboardLayoutKeyMapReader | null
): void {
  defaultKeyboardLayoutKeyMapReader = reader
}

export function resolveKeyboardLayoutKeyMap(
  explicit?: KeyboardLayoutKeyMap | null
): KeyboardLayoutKeyMap | null {
  if (explicit !== undefined) {
    return explicit
  }
  return defaultKeyboardLayoutKeyMapReader?.() ?? null
}
