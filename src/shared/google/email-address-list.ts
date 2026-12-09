// Address headers per RFC 5322: display names may be quoted (with \-escapes) and hold commas, @ and
// <; (comments) and <angle-addrs> may hold commas too. Only the angle-addr, or a bare address, is real.

// `blank`: nothing but whitespace and comments; `unclosed`: a quote, comment or <...> never ends;
// `afterLastAngle`: the outside text after the last closed <...>, or all of it without one.
type Scanned = {
  outside: string
  lastAngle: string | null
  blank: boolean
  unclosed: boolean
  openQuoteOrComment: boolean
  afterLastAngle: string
}

type ScanHooks = {
  // Each char outside quotes, comments and angle brackets.
  at?: (index: number) => void
  commentAt?: (from: number, to: number) => void
  // Each closed <...>.
  angleAt?: (address: string) => void
  // Quotes and comments read as plain text.
  literal?: boolean
}

// Walks one header, dropping comments and keeping quoted text where it stands.
function scan(text: string, { at, commentAt, angleAt, literal = false }: ScanHooks = {}): Scanned {
  let outside = ''
  let lastAngle: string | null = null
  let lastAngleEnd = 0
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
    } else if (char === '(' && !literal) {
      comment = 1
      commentStart = i
    } else if (char === '"' && !literal) {
      quoted = true
      keep(char)
    } else if (angle !== null) {
      if (char === '>') {
        lastAngle = angle
        lastAngleEnd = outside.length
        angleAt?.(angle)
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
  const openQuoteOrComment = quoted || comment > 0
  return {
    outside,
    lastAngle,
    blank,
    unclosed: openQuoteOrComment || angle !== null,
    openQuoteOrComment,
    afterLastAngle: outside.slice(lastAngleEnd)
  }
}

// Reads an entry as someone typed or pasted it: if a quote or comment never closes, reads it again
// with them as plain text, as `O"Brien <ob@x.com>` or a contacts title cut mid-paren needs.
function readTyped(read: (literal: boolean) => Scanned): Scanned {
  const strict = read(false)
  return strict.openQuoteOrComment ? read(true) : strict
}

/** Remove structured address comments, preserving parentheses inside quoted names. */
export function withoutAddressComments(entry: string): string {
  let result = ''
  let from = 0
  const { unclosed } = scan(entry, {
    commentAt: (start, end) => {
      result += `${entry.slice(from, start)} `
      from = end
    }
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
  const at = (index: number) => {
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
  }
  scan(text, { at })
  entries.push(text.slice(start))
  // RFC 5322 allows empty and comment-only entries; they name no one.
  return entries.map((entry) => entry.trim()).filter((entry) => !scan(entry).blank)
}

/**
 * One mailbox's real address, lowercased: inside its last `<...>`, else the bare address. Never
 * from the display name, so `"boss@x.com" <eve@x.com>` is eve@x.com.
 */
export function mailboxAddress(entry: string): string | null {
  return realAddress(scan(entry))
}

/** mailboxAddress for an entry someone typed or pasted, so `O"Brien <ob@x.com>` is ob@x.com. */
export function typedMailboxAddress(entry: string): string | null {
  return realAddress(readTyped((literal) => scan(entry, { literal })))
}

function realAddress({ outside, lastAngle, unclosed }: Scanned): string | null {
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

// An @ with text on both sides, so `Engineer @ Acme` in a pasted contacts title isn't an address.
const BARE_ADDRESS_AT = /(?<=[^\s@])@(?=[^\s@])/g

/**
 * Whether one entry, read as typed, names more than one mailbox: `a@x.com, Lee <l@x.com>`, or a
 * list missing its comma such as `Sam <s@x.com> Lee <l@x.com>` or `Sam <s@x.com> lee@x.com`. Text
 * before a `<...>` is its display name, so `sam@x.com <sam@x.com>` names one.
 */
export function namesSeveralMailboxes(entry: string): boolean {
  // Every mailbox holds an @.
  if (entry.indexOf('@') === entry.lastIndexOf('@')) {
    return false
  }
  let mailboxes = 0
  for (const part of splitAddresses(entry)) {
    let inAngles = 0
    const countAngle = (address: string) => {
      if (address.includes('@')) {
        inAngles += 1
      }
      // `<a@x.com:b@x.com>` names two; an obsolete route (`<@relay:a@x.com>`) still names one.
      const beforeColon = address.slice(0, address.lastIndexOf(':') + 1)
      if (beforeColon.includes('@') && !beforeColon.trimStart().startsWith('@')) {
        inAngles += 1
      }
    }
    const { afterLastAngle } = readTyped((literal) => {
      inAngles = 0
      return scan(part, { angleAt: countAngle, literal })
    })
    mailboxes += inAngles + (afterLastAngle.match(BARE_ADDRESS_AT)?.length ?? 0)
  }
  return mailboxes > 1
}
