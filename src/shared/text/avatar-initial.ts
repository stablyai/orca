// The `u` flag matches whole code points, so emoji or astral names never yield a lone surrogate.
export function avatarInitialFor(name?: string | null): string | undefined {
  return name?.match(/[\p{L}\p{N}]/u)?.[0]
}
