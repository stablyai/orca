/** Drops what terminals and chats add to a copied link: line breaks, spaces, quotes, `<…>`. */
export function cleanPastedPairingCode(input: string): string {
  const cleaned = stripOuterWrappers(input.trim()).replace(/\s+/g, '')
  return cleaned.toLowerCase().startsWith('orca://') || cleaned.startsWith('eyJ') ? cleaned : input
}

export function stripOuterWrappers(value: string): string {
  let start = 0
  while (start < value.length && `'"\`<`.includes(value.charAt(start))) {
    start += 1
  }
  let end = value.length
  while (end > start && `'"\`>`.includes(value.charAt(end - 1))) {
    end -= 1
  }
  return value.slice(start, end)
}
