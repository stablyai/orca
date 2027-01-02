// Safari copies a loopback address without its scheme. Callers must still check the whole address.
export function pastedReturnAddress(pasted: string, redirectUri: string): string {
  const text = pasted.trim()
  const expected = new URL(redirectUri)
  return expected.host && text.startsWith(`${expected.host}/`)
    ? `${expected.protocol}//${text}`
    : text
}
