// Address headers per RFC 5322: display names may be quoted (with \-escapes) and hold commas, @ and
// <; (comments) and <angle-addrs> may hold commas too. Only the angle-addr, or a bare address, is real.

// `blank`: nothing but whitespace and comments; `unclosed`: a quote, comment or <...> never ends;
// `openQuoteOrComment`: a quote or comment never ends.
type Scanned = {
  outside: string
  lastAngle: string | null
  blank: boolean
  unclosed: boolean
  openQuoteOrComment: boolean
}

type ScanOptions = {
  // Called for each char outside quotes, comments and angle brackets.
  at?: (index: number) => void
  commentAt?: (from: number, to: number) => void
  // Called when a quoted string outside angle brackets ends.
  quoteAt?: () => void
  angleAt?: (address: string) => void
  // Quotes and comments are plain text.
  literal?: boolean
}

// Walks one header, dropping comments and keeping quoted text where it stands.
function scan(
  text: string,
  { at, commentAt, quoteAt, angleAt, literal = false }: ScanOptions = {}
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
        if (!quoted && angle === null) {
          quoteAt?.()
        }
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
        angleAt?.(angle)
        angle = null
      } else if (char === '<') {
        // An address holds no <, so the last one before > opens it.
        outside += `<${angle}`
        angle = ''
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
    openQuoteOrComment
  }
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

// A quote or comment that never closes hides nothing, so `O"Brien <a@x.com>` keeps its address.
function readsLiterally(entry: string): boolean {
  return scan(entry).openQuoteOrComment
}

/** The first `<...>` address in an entry, so `"Ops <old@x.com>" <sam@x.com>` gives sam@x.com. */
export function firstAngleAddress(entry: string): string | null {
  let first: string | null = null
  scan(entry, {
    literal: readsLiterally(entry),
    angleAt: (address) => {
      first ??= address
    }
  })
  return first
}

/**
 * Whether one recipient argument names more than one mailbox, so it was really a list:
 * `a@x.com, Lee <lee@x.com>`, or `Sam <s@x.com> Lee <l@x.com>` missing its comma. A part counts its
 * `<...>` addresses and any bare address after them; text before a `<...>` is its display name, so
 * `Lee, Sam <s@x.com>` names one.
 */
export function namesSeveralMailboxes(entry: string): boolean {
  // Every mailbox holds an @, so an entry with at most one names at most one mailbox.
  if (entry.indexOf('@') === entry.lastIndexOf('@')) {
    return false
  }
  let mailboxes = 0
  // The part's text outside comments and <...> since its last <...>, and whether it had one.
  let bare = ''
  let angled = false
  const endPart = () => {
    // After a <...> the next word is another mailbox (`Sam <s@x.com> lee@x.com`); without one, a
    // group name (`Team: a@x.com`) prefixes the bare address.
    const address = angled
      ? bare.trim().split(/\s+/, 1)[0]
      : bare.slice(bare.lastIndexOf(':') + 1).trim()
    if (/^[^\s@]+@[^\s@]+$/.test(address)) {
      mailboxes += 1
    }
    bare = ''
    angled = false
  }
  scan(entry, {
    literal: readsLiterally(entry),
    at: (index) => {
      const char = entry[index]
      if (char === ',' || char === ';') {
        endPart()
      } else {
        bare += char
      }
    },
    // A quoted local part (`"lee"@x.com`) stays one word of a bare address.
    quoteAt: () => {
      bare += 'x'
    },
    angleAt: (address) => {
      angled = true
      bare = ''
      mailboxes += Number(address.includes('@'))
    }
  })
  endPart()
  return mailboxes > 1
}
