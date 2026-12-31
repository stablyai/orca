// Address headers per RFC 5322: display names may be quoted (with \-escapes) and hold commas, @ and
// <; (comments) and <angle-addrs> may hold commas too. Only the angle-addr, or a bare address, is real.

// `afterAngle`: where `outside` continues past `lastAngle`; `blank`: nothing but whitespace and comments;
// `unclosed`: a quote, comment or <...> never ends.
type Scanned = {
  outside: string
  lastAngle: string | null
  angleAddresses: number
  afterAngle: number
  blank: boolean
  unclosed: boolean
}

function isWhitespaceCharCode(code: number, char: string): boolean {
  if (code <= 32) {
    return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11
  }
  return code >= 127 && char.trim().length === 0
}

// Walks one header, dropping comments, keeping quoted text where it stands, and calling `at` for
// each char outside quotes, comments and angle brackets.
function scan(
  text: string,
  at?: (index: number) => void,
  commentAt?: (from: number, to: number) => void
): Scanned {
  let outside = ''
  let lastAngle: string | null = null
  let angleAddresses = 0
  let afterAngle = 0
  let angle: string | null = null
  let quoted = false
  let comment = 0
  let commentStart = 0
  let blank = true
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    const char = text[i]
    if (blank && comment === 0 && code !== 40 && !isWhitespaceCharCode(code, char)) {
      blank = false
    }
    if (comment > 0) {
      if (code === 92) {
        i += 1
      } else {
        comment += code === 40 ? 1 : code === 41 ? -1 : 0
        if (comment === 0) {
          commentAt?.(commentStart, i + 1)
        }
      }
    } else if (quoted) {
      if (code === 92) {
        const pair = text.slice(i, i + 2)
        if (angle === null) {
          outside += pair
        } else {
          angle += pair
        }
        i += 1
      } else {
        if (angle === null) {
          outside += char
        } else {
          angle += char
        }
        quoted = code !== 34
      }
    } else if (code === 40) {
      comment = 1
      commentStart = i
    } else if (code === 34) {
      quoted = true
      if (angle === null) {
        outside += char
      } else {
        angle += char
      }
    } else if (angle !== null) {
      if (code === 62) {
        lastAngle = angle
        angleAddresses += angle.includes('@') ? 1 : 0
        afterAngle = outside.length
        angle = null
      } else {
        angle += char
      }
    } else if (code === 60) {
      angle = ''
    } else {
      outside += char
      at?.(i)
    }
  }
  return {
    outside,
    lastAngle,
    angleAddresses,
    afterAngle,
    blank,
    unclosed: quoted || comment > 0 || angle !== null
  }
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

// A group name holds no address, so a colon after an address stays for validation to reject
// rather than silently dropping that address.
function isGroupName(prefix: string): boolean {
  const { outside, lastAngle, blank } = scan(prefix)
  return !blank && lastAngle === null && !outside.includes('@')
}

/**
 * A comma-separated address list, commas inside quoted names kept: `"Lee, Kim" <lk@x.com>, a@x.com`.
 * A group (`Team: a@x.com, b@x.com;`) gives its mailboxes; an empty one (`Undisclosed:;`) gives none.
 */
export function splitAddresses(header: string | undefined): string[] {
  const text = header ?? ''
  const entries: string[] = []
  let start = 0
  let inGroup = false
  // Only an entry's first colon can open a group, which keeps the name checks linear.
  let colonSeen = false
  scan(text, (index) => {
    const char = text[index]
    if (char === ':' && !colonSeen) {
      colonSeen = true
      if (isGroupName(text.slice(start, index))) {
        inGroup = true
        start = index + 1
      }
    } else if (char === ',' && inGroup) {
      // A mailbox inside a group can't open another group, so colonSeen stays set.
      entries.push(text.slice(start, index))
      start = index + 1
    } else if (char === ',' || (char === ';' && inGroup)) {
      // The entry or group ends here, so the next entry's first colon may open a group.
      entries.push(text.slice(start, index))
      start = index + 1
      colonSeen = false
      inGroup = false
    }
  })
  entries.push(text.slice(start))
  // RFC 5322 allows empty and comment-only entries; they name no one.
  const kept: string[] = []
  for (let i = 0; i < entries.length; i += 1) {
    const trimmed = entries[i].trim()
    if (trimmed.length > 0 && !scan(trimmed).blank) {
      kept.push(trimmed)
    }
  }
  return kept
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
  // A group name splitAddresses kept (`"a@b": x@y;`) prefixes it; an obsolete route (`<@relay:a@x.com>`) its hops.
  const raw = lastAngle ?? outside.replace(/;\s*$/, '')
  let addressStart = 0
  let firstAt = raw.length
  if (raw.includes(':')) {
    scan(raw, (index) => {
      if (raw[index] === ':') {
        addressStart = index + 1
      } else if (raw[index] === '@') {
        firstAt = Math.min(firstAt, index)
      }
    })
  }
  // `a@x.com Team: b@x.com;` is malformed; reading past its colon would drop a@x.com.
  if (lastAngle === null && firstAt < addressStart) {
    return null
  }
  const address = raw.slice(addressStart).trim().toLowerCase()
  return /^[^\s@]+@[^\s@"]+$/.test(address) ? address : null
}

/** Whether one entry holds a second mailbox (a missing comma). A name may repeat its address: `a@x.com <a@x.com>`. */
export function namesSeveralMailboxes(entry: string): boolean {
  const { outside, lastAngle, angleAddresses, afterAngle } = scan(entry)
  return angleAddresses > 1 || (lastAngle !== null && /\S@\S/.test(outside.slice(afterAngle)))
}

/** The real addresses in an address header, lowercased. */
export function mailboxAddresses(header: string | undefined): string[] {
  const entries = splitAddresses(header)
  const addresses: string[] = []
  for (let i = 0; i < entries.length; i += 1) {
    const address = mailboxAddress(entries[i])
    if (address !== null) {
      addresses.push(address)
    }
  }
  return addresses
}
