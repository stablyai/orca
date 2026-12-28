// oxlint-disable-next-line no-control-regex -- kitty CSI-u reports the Escape key, not terminal text.
const KITTY_ESCAPE_RE = /^\x1b\[27(?:;1(?::([123]))?)?u$/
// oxlint-disable-next-line no-control-regex -- kitty CSI-u reports the Ctrl+C key, not terminal text.
const KITTY_CTRL_C_PRESS_RE = /^\x1b\[99;5(?::1)?u$/

export function escapeInputEvent(data: string): 'press' | 'repeat' | 'release' | null {
  if (data === '\x1b') {
    return 'press'
  }
  const match = KITTY_ESCAPE_RE.exec(data)
  if (!match) {
    return null
  }
  return match[1] === '3' ? 'release' : match[1] === '2' ? 'repeat' : 'press'
}

/** One whole write that presses Esc or Ctrl+C, the keys that end an agent's turn. */
export function isAgentInterruptKeyPress(data: string): boolean {
  return data === '\x03' || KITTY_CTRL_C_PRESS_RE.test(data) || escapeInputEvent(data) === 'press'
}
