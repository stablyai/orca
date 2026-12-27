/** Matches empty, whitespace-only or NUL-filled text: no user data is in it. A crash can leave a replaced file
 * at its new size holding only NUL bytes (#18766). */
export function isBlankFileContent(text: string): boolean {
  return /^[\s\0]*$/.test(text)
}

/** Blank text holding a NUL: crash damage. An empty or whitespace-only file may be the user's own edit. */
export function isCrashBlankedFileContent(text: string | null): boolean {
  return text !== null && isBlankFileContent(text) && text.includes('\0')
}
