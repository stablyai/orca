// Why: zod-free so CLI argument validation and backends share one key table without loading Zod.
export const EMULATOR_KEY_NAMES = [
  'Backspace',
  'Delete',
  'Enter',
  'Tab',
  'Escape',
  'Space',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown'
] as const

export type EmulatorKeyName = (typeof EMULATOR_KEY_NAMES)[number]

const KEY_ALIASES: Readonly<Record<string, EmulatorKeyName>> = {
  backspace: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  forwarddelete: 'Delete',
  enter: 'Enter',
  return: 'Enter',
  tab: 'Tab',
  escape: 'Escape',
  esc: 'Escape',
  space: 'Space',
  arrowup: 'ArrowUp',
  up: 'ArrowUp',
  arrowdown: 'ArrowDown',
  down: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  left: 'ArrowLeft',
  arrowright: 'ArrowRight',
  right: 'ArrowRight',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pgup: 'PageUp',
  pagedown: 'PageDown',
  pgdn: 'PageDown',
  pgdown: 'PageDown'
}

export function normalizeEmulatorKeyName(raw: string): EmulatorKeyName | null {
  const token = raw
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '')
  return Object.hasOwn(KEY_ALIASES, token) ? KEY_ALIASES[token] : null
}

export function unknownEmulatorKeyMessage(raw: string): string {
  return `Unknown emulator key "${raw}". Supported keys: ${EMULATOR_KEY_NAMES.join(', ')}`
}
