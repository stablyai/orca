/** WHATWG URLs serialize ::ffff:127.0.0.1 as ::ffff:7f00:1; returns the dotted form of that tail. */
export function dottedIPv4FromMappedTail(tail: string): string {
  const hex = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (!hex) {
    return tail
  }
  const high = Number.parseInt(hex[1]!, 16)
  const low = Number.parseInt(hex[2]!, 16)
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`
}
