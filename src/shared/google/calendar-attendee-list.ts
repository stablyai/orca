import { splitAddresses, withoutAddressComments } from './email-address-list'

const EMAIL = /^(?:"(?:[^"\\]|\\.)+"|[^\s"@<>(),;:]+)@[^.\s"@<>(),;:]+(?:\.[^.\s"@<>(),;:]+)+$/
const NAMED = /^(?:[^"@<>(),;:]|"(?:[^"\\]|\\.)*")*<([^<>]+)>$/
const LEGACY_CONTACT = / · (?:contacts|emailed before|company directory)$/

export function isCalendarMailbox(value: string): boolean {
  return !/[<>\s\p{Cc}]/u.test(value) && EMAIL.test(value)
}

function ambiguousContactLabel(label: string): boolean {
  return label.includes('@') && (/[,;<>]/.test(label) || /\S@\S/.test(label))
}

// Old contact rows put unescaped labels around the addresses. Accept only a single unambiguous field.
function legacyContactAddress(row: string): string | null {
  const end = row.indexOf('> · ')
  const start = row.lastIndexOf(' <', end)
  if (end === -1 || start === -1 || end !== row.lastIndexOf('> · ')) {
    return null
  }
  const name = row.slice(0, start)
  const email = row.slice(start + 2, end)
  const suffix = row.slice(end + 1)
  // Older clients clipped at 120 UTF-16 units, or 119 before a surrogate pair, without a marker.
  if (email.length >= 119) {
    return null
  }
  if (ambiguousContactLabel(name) || ambiguousContactLabel(suffix) || !isCalendarMailbox(email)) {
    return null
  }
  return email.toLowerCase()
}

export function calendarAttendeeList(value: string): string[] | null {
  const row = value.trim()
  if (LEGACY_CONTACT.test(row)) {
    const email = legacyContactAddress(row)
    return email === null ? null : [email]
  }
  const addresses: string[] = []
  for (const entry of splitAddresses(row)) {
    const text = withoutAddressComments(entry).trim()
    const email = NAMED.exec(text)?.[1]?.trim() ?? text
    if (!isCalendarMailbox(email)) {
      return null
    }
    addresses.push(email.toLowerCase())
  }
  return addresses
}
