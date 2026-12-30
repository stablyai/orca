/**
 * A browser can copy a sign-in's return address without its scheme (Safari does for loopback). Text
 * that starts with the expected host and `/` gets the expected address's scheme; anything else is
 * left as pasted. The caller still checks the whole address.
 */
export function pastedReturnAddress(pasted: string, redirectUri: string): string {
  const text = pasted.trim()
  const expected = new URL(redirectUri)
  return expected.host && text.startsWith(`${expected.host}/`)
    ? `${expected.protocol}//${text}`
    : text
}
