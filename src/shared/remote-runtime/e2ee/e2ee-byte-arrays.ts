export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0
  for (let i = 0; i < parts.length; i++) {
    total += parts[i]!.length
  }
  const result = new Uint8Array(total)
  let offset = 0
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!
    result.set(part, offset)
    offset += part.length
  }
  return result
}

export function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) {
    return false
  }
  let difference = 0
  for (let index = 0; index < left.length; index++) {
    difference |= left[index]! ^ right[index]!
  }
  return difference === 0
}
