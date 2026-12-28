// This is one decoded RGBA pool, not a pane-wide cap: retained Kitty blobs add 32MB and pending WASM decoders ~3×11MB. Worst case is ~98MB/pane with no cross-pane budget.
export const INLINE_IMAGE_STORAGE_LIMIT_MB = 32

// Centralize null handling: ?? true and !== false previously disagreed on stored null.
export function resolveTerminalInlineImagesEnabled(value: boolean | null | undefined): boolean {
  return value !== false
}
