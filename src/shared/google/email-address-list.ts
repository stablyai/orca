// Address headers per RFC 5322: display names may be quoted (with \-escapes) and hold commas, @ and
// <; (comments) and <angle-addrs> may hold commas too. Only the angle-addr, or a bare address, is real.

// `blank`: nothing but whitespace and comments; `unclosed`: a quote, comment or <...> never ends.
type Scanned = { outside: string; lastAngle: string | null; blank: boolean; unclosed: boolean }

// Walks one header, dropping comments, keeping quoted text where it stands, and calling `at` for
// each char outside quotes, comments and angle brackets.
function scan(
  text: string,
  at?: (index: number) => void,
  commentAt?: (from: number, to: number) => void
): Scanned {
  let outside = ''
  let lastAngle: string | null = null
  let angle: string | null = null
  let quoted = false
  let comment = 0
  let commentStart = 0
  let blank = true
  const keep = (part: string) => {
    if (angle === null) {
      outside += part
    } else {
      angle += part
    }
  }
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (comment === 0 && char !== '(' && char.trim()) {
      blank = false
    }
    if (comment > 0) {
      if (char === '\\') {
        i += 1
      } else {
        comment += char === '(' ? 1 : char === ')' ? -1 : 0
        if (comment === 0) {
          commentAt?.(commentStart, i + 1)
        }
      }
    } else if (quoted) {
      if (char === '\\') {
        keep(text.slice(i, i + 2))
        i += 1
      } else {
        keep(char)
        quoted = char !== '"'
      }
    } else if (char === '(') {
      comment = 1
      commentStart = i
    } else if (char === '"') {
      quoted = true
      keep(char)
    } else if (angle !== null) {
      if (char === '>') {
        lastAngle = angle
        angle = null
      } else {
        angle += char
      }
    } else if (char === '<') {
      angle = ''
    } else {
      outside += char
      at?.(i)
    }
  }
  return { outside, lastAngle, blank, unclosed: quoted || comment > 0 || angle !== null }
}

/** Remove structured address comments, preserving parentheses inside quoted names. */
export function withoutAddressComments(entry: string): string {
  let result = ''
  let from = 0
  const { unclosed } = scan(entry, undefined, (start, end) => {
    result += `${entry.slice(from, start)} `
    from = end
  })
  return unclosed ? entry : result + entry.slice(from)
}

function groupName(text: string): boolean {
  let forbidden = false
  const { blank, unclosed, lastAngle } = scan(text, (index) => {
    forbidden ||= '<>[]@,:;\\)'.includes(text[index])
  })
  return !blank && !unclosed && lastAngle === null && !forbidden
}

/** Mailboxes in an address list, preserving quoted names and expanding RFC 5322 groups. */
export function splitAddresses(header: string | undefined): string[] {
  const text = header ?? ''
  const entries: string[] = []
  let start = 0
  let group: { entries: string[]; closed: boolean } | null = null
  let malformed = false
  const finish = (end: number): void => {
    if (group) {
      // After a group's semicolon only comments/whitespace may precede the next address comma.
      if (!group.closed || !scan(text.slice(start, end)).blank) {
        malformed = true
      } else {
        for (const entry of group.entries) {
          entries.push(entry)
        }
      }
      group = null
    } else {
      entries.push(text.slice(start, end))
    }
    start = end + 1
  }
  const { unclosed } = scan(text, (index) => {
    // finish checks a closed group's entire suffix, including quoted or parenthesized text.
    if (malformed || (group?.closed && text[index] !== ',')) {
      return
    }
    const char = text[index]
    if (char === ',' && (!group || group.closed)) {
      finish(index)
    } else if (char === ',') {
      group!.entries.push(text.slice(start, index))
      start = index + 1
    } else if (char === ':') {
      if (group || !groupName(text.slice(start, index))) {
        malformed = true
        return
      }
      group = { entries: [], closed: false }
      start = index + 1
    } else if (char === ';' && group) {
      group.entries.push(text.slice(start, index))
      group.closed = true
      start = index + 1
    }
  })
  finish(text.length)
  if (malformed || unclosed) {
    // Do not partially accept a broken group: retain its original tokens for address validation.
    entries.length = 0
    start = 0
    scan(text, (index) => {
      if (text[index] === ',') {
        entries.push(text.slice(start, index))
        start = index + 1
      }
    })
    entries.push(text.slice(start))
  }
  // RFC 5322 allows empty and comment-only entries; they name no one.
  return entries.map((entry) => entry.trim()).filter((entry) => !scan(entry).blank)
}

/**
 * One mailbox's real address, lowercased: inside its last `<...>`, else the bare address. Never
 * from the display name, so `"boss@x.com" <eve@x.com>` is eve@x.com.
 */
export function mailboxAddress(entry: string): string | null {
  const { outside, lastAngle, unclosed } = scan(entry)
  if (unclosed) {
    return null
  }
  // A group (`team: a@x.com;`) prefixes its name; an obsolete route (`<@relay:a@x.com>`) its hops.
  const raw = lastAngle ?? outside.replace(/;\s*$/, '')
  const address = raw
    .slice(raw.lastIndexOf(':') + 1)
    .trim()
    .toLowerCase()
  return /^[^\s@]+@[^\s@"]+$/.test(address) ? address : null
}

/** The real addresses in an address header, lowercased. */
export function mailboxAddresses(header: string | undefined): string[] {
  return splitAddresses(header).flatMap((entry) => mailboxAddress(entry) ?? [])
}
