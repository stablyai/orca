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
  // A group name splitAddresses kept (`"a@b": x@y;`) prefixes it; an obsolete route (`<@relay:a@x.com>`) its hops.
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

const QUOTED = /"(?:[^"\\]|\\.)*"/g
const ANGLE = /<([^<>]+)>/g

// The entry without comments or quoted display names, which may hold anything an address can. A
// quote or comment that never closes hides nothing, so `O"Brien <a@x.com>` keeps its address.
function addressSyntax(entry: string): string {
  return withoutAddressComments(entry).replace(QUOTED, ' ')
}

function angleTexts(text: string): string[] {
  return Array.from(text.matchAll(ANGLE), (match) => match[1])
}

/** The `<...>` addresses in an entry, so `"Ops <old@x.com>" <sam@x.com>` gives only sam@x.com. */
export function angleAddresses(entry: string): string[] {
  return entry.includes('<') ? angleTexts(addressSyntax(entry)) : []
}

/**
 * Whether one recipient argument names more than one mailbox, so it was really a list:
 * `a@x.com, Lee <lee@x.com>`, or `Sam <s@x.com> Lee <l@x.com>` missing its comma. A part with a
 * `<...>` counts those; otherwise a bare address counts, so `Lee, Sam <s@x.com>` names one.
 */
export function namesSeveralMailboxes(entry: string): boolean {
  // Every mailbox holds an @, so an entry with at most one names at most one mailbox.
  if (entry.indexOf('@') === entry.lastIndexOf('@')) {
    return false
  }
  let mailboxes = 0
  for (const part of addressSyntax(entry).split(/[,;]/)) {
    const angles = part.includes('<') ? angleTexts(part) : []
    // A group name (`Team: a@x.com`) prefixes the bare address.
    const bare = part.slice(part.lastIndexOf(':') + 1).trim()
    mailboxes +=
      angles.length > 0
        ? angles.filter((address) => address.includes('@')).length
        : Number(/^[^\s@]+@[^\s@]+$/.test(bare))
    if (mailboxes > 1) {
      return true
    }
  }
  return false
}
