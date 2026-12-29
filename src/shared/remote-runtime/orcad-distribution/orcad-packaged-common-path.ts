const PACKAGED_COMMON_ALLOWED_PREFIXES = [
  'app.asar.unpacked/out/mobile-web/',
  'app.asar.unpacked/out/cli/',
  'node_modules/'
] as const

/** Validates a Resources/-relative path used by schemaVersion 5 `packagedCommonPaths`. */
export function isSafeOrcadPackagedCommonPath(value: unknown): value is string {
  if (typeof value !== 'string' || !value || /[\\\0:]/.test(value)) {
    return false
  }
  return (
    PACKAGED_COMMON_ALLOWED_PREFIXES.some((prefix) => value.startsWith(prefix)) &&
    value.split('/').every((s) => s !== '' && !/[. ]$/.test(s))
  )
}
