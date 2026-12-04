// Why: zod-free so the CLI flag parser can validate buttons without loading the RPC schemas.
export const BROWSER_MOUSE_BUTTONS = ['left', 'right', 'middle', 'back', 'forward'] as const
export type BrowserMouseButton = (typeof BROWSER_MOUSE_BUTTONS)[number]

export function isBrowserMouseButton(value: string): value is BrowserMouseButton {
  return BROWSER_MOUSE_BUTTONS.some((button) => button === value)
}
