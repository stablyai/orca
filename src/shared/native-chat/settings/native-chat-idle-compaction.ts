export type NativeChatIdleCompactionSettings = {
  /** On by default: compact a long idle Claude chat while its prompt cache is still warm. */
  nativeChatIdleCompaction?: boolean
}

/** Absent means on; persisted settings are untrusted. */
export function nativeChatIdleCompactionEnabled(
  settings: { readonly nativeChatIdleCompaction?: unknown } | null | undefined
): boolean {
  return settings?.nativeChatIdleCompaction !== false
}
