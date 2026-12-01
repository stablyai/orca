/** A crash can leave a replaced file at its new size holding only NUL bytes (#18766), so no user data is in it. */
export function isBlankFileContent(text: string): boolean {
  return /^[\s\0]*$/.test(text)
}
