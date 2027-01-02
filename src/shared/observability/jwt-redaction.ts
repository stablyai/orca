const JWT_PART_MIN = 10

function isJwtPartChar(code: number): boolean {
  return (
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    (code >= 0x30 && code <= 0x39) ||
    code === 0x5f ||
    code === 0x2d
  )
}

function jwtPartEnd(input: string, start: number): number {
  let end = start
  while (end < input.length && isJwtPartChar(input.charCodeAt(end))) {
    end++
  }
  return end
}

/** Each greedy part ends at its character run's end, so a token starting at `start` fails the same
 *  way for every later "eyJ" in the same run; resuming after the run keeps the scan linear. */
export function findJwtSpans(input: string): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = []
  let from = 0
  for (let start = input.indexOf('eyJ'); start !== -1; start = input.indexOf('eyJ', from)) {
    const header = jwtPartEnd(input, start + 3)
    from = header
    if (header - (start + 3) < JWT_PART_MIN || input[header] !== '.') {
      continue
    }
    const payload = jwtPartEnd(input, header + 1)
    if (payload - (header + 1) < JWT_PART_MIN || input[payload] !== '.') {
      continue
    }
    const signature = jwtPartEnd(input, payload + 1)
    if (signature - (payload + 1) < JWT_PART_MIN) {
      continue
    }
    spans.push({ start, end: signature })
    from = signature
  }
  return spans
}

export function replaceJwts(input: string, marker: (jwt: string) => string): string {
  const spans = findJwtSpans(input)
  if (spans.length === 0) {
    return input
  }
  const parts: string[] = []
  let copiedThrough = 0
  for (const { start, end } of spans) {
    parts.push(input.slice(copiedThrough, start), marker(input.slice(start, end)))
    copiedThrough = end
  }
  parts.push(input.slice(copiedThrough))
  return parts.join('')
}
