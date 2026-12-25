// Node/libuv errno codes (`EACCES`, `E2BIG`); anchored and capped so a code can't carry a path.
export const ERRNO_CODE_PATTERN = /^E[A-Z0-9]{1,15}$/

export function errnoCodeOrUnknown(error: unknown): string {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null
  return typeof code === 'string' && ERRNO_CODE_PATTERN.test(code) ? code : 'unknown'
}

export function hasErrorCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

/** ENOENT only; use `isDefinitiveAbsence` when a file in place of a parent folder also means absent. */
export function isFileMissing(error: unknown): boolean {
  return hasErrorCode(error, 'ENOENT')
}
