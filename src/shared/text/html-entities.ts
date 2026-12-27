// The named entities page titles, descriptions and agent-written forms use; numeric references cover the rest.
const NAMED_HTML_ENTITIES: ReadonlyMap<string, string> = new Map(
  'amp& AMP& lt< LT< gt> GT> quot" QUOT" apos\' nbsp\u00a0 ndash– mdash— hellip… lsquo‘ rsquo’ sbquo‚ ldquo“ rdquo” bdquo„ laquo« raquo» lsaquo‹ rsaquo› middot· bull• copy© COPY© reg® REG® trade™ times× deg° euro€ pound£ yen¥ cent¢ sect§ para¶ rarr→ larr← rArr⇒ lArr⇐ Rarr↠ Larr↞ Lt≪ Gt≫'
    .split(' ')
    .map((entry): [string, string] => [entry.slice(0, -1), entry.slice(-1)])
)

// HTML interprets legacy numeric references 0x80-0x9f as Windows-1252 characters.
const WIN1252_REPLACEMENTS = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ'

/** Decodes one `&...;` entity. With `strict`, names are case-sensitive and control/noncharacter numbers map to U+FFFD. */
export function decodeHtmlEntity(entity: string, strict = false): string {
  const body = entity.slice(1, -1)
  if (body[0] !== '#') {
    return (
      NAMED_HTML_ENTITIES.get(body) ??
      (strict ? undefined : NAMED_HTML_ENTITIES.get(body.toLowerCase())) ??
      entity
    )
  }
  const hex = body[1] === 'x' || body[1] === 'X'
  const c = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10)
  if (
    c === 0 ||
    c > 0x10ffff ||
    (c >= 0xd800 && c <= 0xdfff) ||
    (strict &&
      (c <= 8 ||
        c === 11 ||
        (c >= 14 && c <= 31) ||
        (c >= 127 && c <= 159) ||
        (c >= 0xfdd0 && c <= 0xfdef) ||
        (c & 0xffff) >= 0xfffe))
  ) {
    return '\ufffd'
  }
  return !strict && c >= 0x80 && c <= 0x9f
    ? WIN1252_REPLACEMENTS[c - 0x80]
    : String.fromCodePoint(c)
}

const HTML_ENTITY_RE = /&(?:#x[0-9a-f]+|#\d+|[a-z]+);/gi
const STRICT_ENTITY_RE = /&(?:#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{1,10});/gi

/** Decodes numeric references and the common named entities; any other entity stays literal. */
export function decodeHtmlEntities(text: string, strict = false): string {
  return text.includes('&')
    ? text.replace(strict ? STRICT_ENTITY_RE : HTML_ENTITY_RE, (entity) =>
        decodeHtmlEntity(entity, strict)
      )
    : text
}
