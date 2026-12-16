/**
 * A Bloom filter over lowercase a-z words: about 1 byte a word instead of the word, so a ~90k-word list fits
 * in a phone's page bundle. A false "yes" (~2%) only makes dictation leave a word alone.
 */
export type WordFilter = { bits: number; hashes: number; base64: string }

// Double hashing over two FNV-1a variants; the generator and the reader must agree on this.
function visitSlots(
  word: string,
  bits: number,
  hashes: number,
  visit: (slot: number) => boolean
): boolean {
  let first = 0x811c9dc5
  let second = 0x01000193
  for (let index = 0; index < word.length; index++) {
    const code = word.charCodeAt(index)
    first = Math.imul(first ^ code, 0x01000193)
    second = Math.imul(second ^ code, 0x5bd1e995) ^ (second >>> 15)
  }
  const step = (second | 1) >>> 0
  for (let index = 0; index < hashes; index++) {
    if (!visit(((first >>> 0) + index * step) % bits)) {
      return false
    }
  }
  return true
}

export function wordFilterSlots(word: string, bits: number, hashes: number): number[] {
  const slots: number[] = []
  visitSlots(word, bits, hashes, (slot) => {
    slots.push(slot)
    return true
  })
  return slots
}

/** Whether `word` may be in the filter: false is certain, true is right ~98% of the time. */
export function createWordFilterLookup(filter: WordFilter): (word: string) => boolean {
  const decoded = atob(filter.base64)
  const bytes = new Uint8Array(decoded.length)
  for (let i = 0; i < decoded.length; i++) {
    bytes[i] = decoded.charCodeAt(i)
  }
  const present = (slot: number) => (bytes[slot >>> 3] & (1 << (slot & 7))) !== 0
  return (word) => visitSlots(word, filter.bits, filter.hashes, present)
}
