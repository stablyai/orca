const PAIRING_CODE_ONLY = /^(?:orca:\/\/pair\/?(?:\?code=|#)|eyJ)[\w+/-]+={0,2}$/i

/** Drops what terminals and chats add to a copied link: line breaks, spaces, quotes, `<…>`. */
export function cleanPastedPairingCode(input: string): string {
  const cleaned = stripOuterWrappers(input.replace(/\s+/g, ''))
  return PAIRING_CODE_ONLY.test(cleaned) ? cleaned : input
}

// Why: Notes and Messages turn typed quotes into curly ones.
export function stripOuterWrappers(value: string): string {
  let start = 0
  while (start < value.length && `'"\`<\u2018\u201c`.includes(value.charAt(start))) {
    start += 1
  }
  let end = value.length
  while (end > start && `'"\`>\u2019\u201d`.includes(value.charAt(end - 1))) {
    end -= 1
  }
  return value.slice(start, end)
}
