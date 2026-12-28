/** A piece of a Slack message as the chat shows it. `text` is the message's own words, markdown as
 *  typed (Slack's `&lt;` escapes included, which markdown shows as `<`); the rest come from one
 *  `<…>`, their text taken from labels and never trusted. */
export type SlackMarkupSegment =
  | { kind: 'text'; text: string }
  | { kind: 'mention'; text: string }
  | { kind: 'plain'; text: string }
  | { kind: 'link'; url: string; text: string }

/** Slack people a chat knows, name by user id. */
export type SlackPeople = ReadonlyMap<string, string>

// A token holds no `<` or `>`; Slack escapes those inside it.
const TOKEN = /<([^<>]+)>/g
const SAFE_LINK = /^(?:https?:\/\/|mailto:)/i
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i
const BROADCASTS = new Set(['here', 'channel', 'everyone'])
// Characters a label could use to start markdown, HTML or math of its own. Written as entities,
// since chat markdown reads a backslash before a bracket as math.
const MARKDOWN_PUNCTUATION = /[\\`*_[\]<>~$|&]/g

function decodeEntities(text: string): string {
  return text.replace(/&(lt|gt|amp);/g, (_, name: string) =>
    name === 'lt' ? '<' : name === 'gt' ? '>' : '&'
  )
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function escapeMarkdown(text: string): string {
  return text.replace(MARKDOWN_PUNCTUATION, (char) => `&#${char.charCodeAt(0)};`)
}

function prefixed(prefix: string, label: string): string {
  return label.startsWith(prefix) ? label : `${prefix}${label}`
}

/** One `<…>` token as the chat shows it; `people` names a bare `<@U…>`. */
export function slackTokenSegment(
  raw: string,
  body: string,
  people?: SlackPeople | null
): SlackMarkupSegment {
  const bar = body.indexOf('|')
  const target = decodeEntities(bar === -1 ? body : body.slice(0, bar))
  const label = bar === -1 ? '' : oneLine(decodeEntities(body.slice(bar + 1)))
  if (target.startsWith('@')) {
    const name = label || people?.get(target.slice(1))
    return name ? { kind: 'mention', text: prefixed('@', name) } : { kind: 'plain', text: '@user' }
  }
  if (target.startsWith('#')) {
    return label
      ? { kind: 'mention', text: prefixed('#', label) }
      : { kind: 'plain', text: '#channel' }
  }
  if (target.startsWith('!')) {
    const command = target.slice(1).split('^')[0] ?? ''
    if (BROADCASTS.has(command)) {
      return { kind: 'mention', text: `@${command}` }
    }
    if (command === 'subteam') {
      return label
        ? { kind: 'mention', text: prefixed('@', label) }
        : { kind: 'plain', text: '@group' }
    }
    return { kind: 'plain', text: label || raw }
  }
  if (SAFE_LINK.test(target)) {
    return { kind: 'link', url: target, text: label || target }
  }
  // Another scheme opens nothing here; any other `<…>` is the asker's own text, shown as typed.
  return URL_SCHEME.test(target)
    ? { kind: 'plain', text: label || target }
    : { kind: 'plain', text: raw }
}

/** A Slack message split at its `<…>` tokens, in order. */
export function slackMarkupSegments(text: string): SlackMarkupSegment[] {
  const segments: SlackMarkupSegment[] = []
  let last = 0
  for (const match of text.matchAll(TOKEN)) {
    if (match.index > last) {
      segments.push({ kind: 'text', text: text.slice(last, match.index) })
    }
    segments.push(slackTokenSegment(match[0], match[1]!))
    last = match.index + match[0].length
  }
  if (last < text.length) {
    segments.push({ kind: 'text', text: text.slice(last) })
  }
  return segments
}

function linkMarkdown(url: string, text: string): string {
  // `&` as an entity, not `%26`: markdown decodes it back to the URL's own `&` once, so a query
  // keeps its separators and an entity name in the URL is never decoded a second time.
  const destination = url.replace(/[\s<>\\&]/g, (char) =>
    char === '&' ? '&amp;' : encodeURIComponent(char)
  )
  return `[${escapeMarkdown(text)}](<${destination}>)`
}

/** A Slack message as plain words for a title or a quoted line: a mention as `@Name`, a channel as
 *  `#name`, a link as its text, and Slack's `&amp;`, `&lt;` and `&gt;` as the characters typed. */
export function slackMarkupPlainText(text: string): string {
  return slackMarkupSegments(text)
    .map((segment) => (segment.kind === 'text' ? decodeEntities(segment.text) : segment.text))
    .join('')
}

// A person, channel or ping written exactly as Slack writes one, ids and all.
const SLACK_ID_TOKEN =
  /<((?:@(?:[UW][A-Z0-9]{2,}|ou_\w+|\d{17,19})|#[CG][A-Z0-9]{2,}|!(?:here|channel|everyone)|!subteam\^S[A-Z0-9]+)(?:\|[^<>]*)?)>/g
const SLACK_ID_TOKEN_PROBE = new RegExp(SLACK_ID_TOKEN.source)

export function hasSlackMentionMarkup(text: string): boolean {
  return text.includes('<') && SLACK_ID_TOKEN_PROBE.test(text)
}

/** An agent's own words with the Slack mentions in them as plain names, for a notification or a
 *  preview. Only what carries a Slack id is read; any other `<…>` is the agent's text. */
export function slackMentionsPlainText(text: string): string {
  return text.includes('<')
    ? text.replace(SLACK_ID_TOKEN, (raw, body: string) => slackTokenSegment(raw, body).text)
    : text
}

/** Run `transform` while shielding resolved Slack mention text from syntax stripping (e.g. Markdown). */
export function transformWithPlainSlackMentions(
  text: string,
  transform: (masked: string) => string
): string {
  if (!hasSlackMentionMarkup(text)) {
    return transform(text)
  }
  let tag = '\uE000'
  if (text.includes(tag)) {
    const used = new Set<number>()
    for (let i = 0; i < text.length; i += 1) {
      used.add(text.charCodeAt(i))
    }
    let cp = 0xe002
    while (cp <= 0xf8ff && used.has(cp)) {
      cp += 1
    }
    tag = cp <= 0xf8ff ? String.fromCharCode(cp) : '\uE000\uE002'
  }
  const mentions: string[] = []
  const masked = text.replace(SLACK_ID_TOKEN, (raw, body: string) => {
    mentions.push(slackTokenSegment(raw, body).text)
    return `${tag}${mentions.length - 1}\uE001`
  })
  return transform(masked).replace(
    new RegExp(`${tag}(\\d+)\uE001`, 'g'),
    (_, id: string) => mentions[Number(id)] ?? ''
  )
}

/** A mention in the drawn form: a link to this marker, which the chat draws as a mention. */
export const SLACK_MENTION_HREF = 'orca-mention:'
// Each character as typed, or as the escape or character reference markdown decodes to it.
const TYPED_MARKER = new RegExp(
  Array.from(SLACK_MENTION_HREF, (char) => {
    const code = char.charCodeAt(0)
    const spelled = `\\\\?${char}|&#0*${code};|&#x0*${code.toString(16)};`
    return char === ':' ? `(${spelled}|&colon;)` : `(?:${spelled})`
  }).join(''),
  'gi'
)

/** The asker's own text never forms the marker: a zero-width joiner breaks it, in the drawn form only. */
function breakTypedMarker(typed: string): string {
  return typed.replace(
    TYPED_MARKER,
    (marker, colon: string) => `${marker.slice(0, -colon.length)}\u200d${colon}`
  )
}

const LANGUAGE_LINE = /^[\w+#.-]*[ \t]*\n/
const LAST_LINE_BLANK = /\n[ \t]*$/
const ONLY_LIST_MARKERS = /^(?:[ \t]*(?:[-*+]|\d{1,9}[.)])(?=[ \t]))*[ \t]*$/
const LIST_OR_HEADING_MARKER = /^(?:[-*]+|\+|#{1,6}|\d{1,9}[.)])(?=\s|$)/
const INDENTED_LINE_BELOW = /^[ \t]*\n(?: {4}| {0,3}\t)[ \t]*/

function blockOnOwnLines(indent: string, code: string, languageLine: string): string {
  const lines = code
    .slice(languageLine.length)
    .replace(LAST_LINE_BLANK, '')
    .split('\n')
    .map((line) => (!line || line.startsWith(indent) ? line : indent + line))
  return `${indent}\`\`\`${languageLine || '\n'}${lines.join('\n')}\n${indent}\`\`\``
}

function escapeMarkerEnd(marker: string): string {
  return `${marker.slice(0, -1)}&#${marker.charCodeAt(marker.length - 1)};`
}

function textBelowBlock(indent: string, text: string, last: boolean): string {
  const lineBelow = indent ? null : INDENTED_LINE_BELOW.exec(text)
  const words = lineBelow ? text.slice(lineBelow[0].length) : text.replace(/^[ \t]+/, '')
  if (words.startsWith('\n') || (!words && last)) {
    return words
  }
  // The words start no list or heading on their new line.
  return `\n${indent}${words.replace(LIST_OR_HEADING_MARKER, escapeMarkerEnd)}`
}

/** Slack pairs fences in order wherever they stand, and glues them to a block's first and last lines;
 *  markdown wants each on its own line. Gives a block that starts a line its own fences. A message
 *  holding any block the two would still pair differently stays as it is: fixing only some of its
 *  fences would move the text between the others into code. */
function fencesOnOwnLines(markdown: string): string {
  const parts = markdown.split('```')
  if (parts.length < 3 || parts.length % 2 === 0 || markdown.includes('````')) {
    return markdown
  }
  const drawn: string[] = []
  let text = parts[0]!
  for (let i = 1; i < parts.length; i += 2) {
    const code = parts[i]!
    const below = parts[i + 1]!
    const last = i + 2 === parts.length
    const multiLine = code.includes('\n')
    const closesAtLineStart = LAST_LINE_BLANK.test(code)
    const lineStart = text.lastIndexOf('\n') + 1
    const before = text.slice(lineStart)
    const startsLine = (i === 1 || lineStart > 0) && ONLY_LIST_MARKERS.test(before)
    if (!multiLine || (!startsLine && !closesAtLineStart)) {
      drawn.push(text, '```', code, '```')
      text = below
      continue
    }
    if (!startsLine || !/^ {0,3}$/.test(before)) {
      return markdown
    }
    const closesOnOwnLine =
      closesAtLineStart && (/^[ \t]*\n/.test(below) || (last && !below.trim()))
    const languageLine = (closesOnOwnLine ? LANGUAGE_LINE : /^\n/).exec(code)?.[0] ?? ''
    drawn.push(text.slice(0, lineStart), blockOnOwnLines(before, code, languageLine))
    text = closesOnOwnLine ? below : textBelowBlock(before, below, last)
  }
  return drawn.join('') + text
}

// Slack's `*bold*` where Markdown would draw italics (never inside a word, as in `2*3*4`), or text whose
// stars stay: code blocks, indented code, inline code, link destinations and formulas.
const BOLD_OR_KEPT = new RegExp(
  [
    /```[^]*?(?:```(?:[ \t]*(?:\n(?: {4}| {0,3}\t).*)+)?|$)/,
    /(?<=^|\n)(?= {4}| {0,3}\t)(?<=^|(?:^|\n)[ \t]*\n|(?:^|\n) {0,3}#{1,6}[ \t].*\n).*(?:\n(?: {4}| {0,3}\t).*)*/,
    // Ends with its paragraph, list item or heading.
    /(?<!`)(?<ticks>`+)(?!`)(?:(?!\n(?:[ \t]*\n| {0,3}(?:[-*+]|#{1,6}|\d{1,9}[.)])[ \t]|(?<=(?:^|\n) {0,3}#{1,6}[ \t].*\n)))[^])*?(?<!`)\k<ticks>(?!`)/,
    /<[^<>]*>/,
    // Deep lines below a bare marker are code.
    /(?<=^|\n)[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]*(?:\n(?: {4}| {0,3}\t).*)+/,
    /(?<=^|\n)(?<markers>[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)+)(?=\S)/,
    /\]\((?!<)(?:(?:[^\s()]|\([^\s()]*\))*(?=[) \t])|\S*)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'))?/,
    /(?<=^|\n) {0,3}\[[^\]\n]+\]:[ \t]*\S+/,
    /(?<![\p{L}\p{N}])(?:https?:\/\/|www\.)[^\s<]+/u,
    /\$\$[^$]+\$\$|\\\((?:(?!\\[()]).)*\\\)|\\\[(?:(?!\\[[\]])[^])*\\\]/,
    // `$5 *each* or $6` is no formula.
    /(?<![\\$])\$(?![\s$])[^$`]*(?<![\s$])\$(?!\d)/,
    /(?<![\p{Lu}\p{Ll}\p{N}\\^*])\*(?![\s*])(?<bold>(?:`[^`\n]+`|<[^<>]*>|(?!\]\((?!<)(?:[^\s()*]|\([^\s()*]*\))*(?:\([^\s()*]*)?\*)[^`<*|\n])+)(?<![\s\\^])\*(?![\p{Lu}\p{Ll}\p{N}*])/u
  ]
    .map((part) => part.source)
    .join('|'),
  'gu'
)
/** Whether the text after these list markers is code: five or more columns after one, tabs at every fourth. */
function listTextIsCode(markers: string): boolean {
  let column = 0
  let gap = 0
  for (const char of markers) {
    const width = char === '\t' ? 4 - (column % 4) : 1
    column += width
    gap = char === ' ' || char === '\t' ? gap + width : 0
    if (gap > 4 && column > gap) {
      return true
    }
  }
  return false
}

// Longer messages keep their marks: drawing them must not hold up the chat.
const MAX_STYLED_LENGTH = 20_000
// Four spaces before a list marker: an item of a nested list, or more of the paragraph and its code.
const LIST_OR_SAME_CODE = /^`[^]*\n(?: {4}| {0,3}\t)[ \t]*(?:[-*+]|#{1,6}|\d{1,9}[.)])[ \t]/

/** Whether Markdown ends each code block at the fence Slack does: alone on its line, as far in as its start. */
function fencesPairAlike(markdown: string): boolean {
  let indent: string | null = null
  for (const line of markdown.split('\n')) {
    const fences = line.split('```').length - 1
    if (fences === 0 || (indent === null && fences % 2 === 0)) {
      continue
    }
    const start = /^([ \t]*)```(.*)$/.exec(line)
    if (!start || (indent !== null && (start[1] !== indent || start[2]!.trim()))) {
      return false
    }
    indent = indent === null ? start[1]! : null
  }
  return true
}

/** Slack's bold as Markdown writes it. */
function slackBoldAsMarkdown(markdown: string): string {
  if (
    markdown.length > MAX_STYLED_LENGTH ||
    !markdown.includes('*') ||
    /~~~|````/.test(markdown) ||
    !fencesPairAlike(markdown)
  ) {
    return markdown
  }
  let unsure = false
  let codeEnd = 0
  const styled = markdown.replace(
    BOLD_OR_KEPT,
    (kept: string, ticks?: string, markers?: string, bold?: string, start = 0) => {
      if (markers && listTextIsCode(markers)) {
        const lineEnd = markdown.indexOf('\n', start)
        codeEnd = lineEnd === -1 ? markdown.length : lineEnd
      }
      unsure ||=
        (Boolean(ticks) && LIST_OR_SAME_CODE.test(kept)) || (start < codeEnd && kept.includes('\n'))
      return bold && start >= codeEnd ? `**${bold}**` : kept
    }
  )
  return unsure ? markdown : styled
}

// A drawn mention or link, or an escape: Slack's own, or a label's punctuation.
const DRAWN_LINK_OR_ESCAPE = /\[([^[\]]*)\]\(<[^<>]*>\)|&(?:lt|gt|amp|#(\d+));/g

/** One pass, so a typed `&#96;` (sent as `&amp;#96;`) stays as typed. */
function shownCode(code: string): string {
  return code.replace(DRAWN_LINK_OR_ESCAPE, (raw, label?: string, charCode?: string) =>
    label !== undefined
      ? shownCode(label)
      : charCode
        ? String.fromCharCode(Number(charCode))
        : decodeEntities(raw)
  )
}

type MarkdownNode = { type: string; value?: string; children?: MarkdownNode[] }

/** Draws a Slack message's code as Slack does: its escapes as the characters typed, its mentions and
 *  links as their text. Runs on the parsed drawn form: decoded before that, a message could get out
 *  of its code and write HTML. */
export function showSlackCodeEscapes(node: MarkdownNode): void {
  if ((node.type === 'code' || node.type === 'inlineCode') && node.value) {
    node.value = shownCode(node.value)
  }
  node.children?.forEach(showSlackCodeEscapes)
}

/** A Slack message in two forms: `text` reads as Slack shows it (copy, titles, previews), with
 *  links as `text (url)`; `markdown` is what the chat draws, its mentions as `SLACK_MENTION_HREF`
 *  links, every label escaped, glued code fences on their own lines, Slack's bold as Markdown's,
 *  and code left to `showSlackCodeEscapes`. Null when both would equal the message. */
export function slackMarkupShownText(text: string): { text: string; markdown: string } | null {
  if (!/[<&*]|```/.test(text)) {
    return null
  }
  const segments = slackMarkupSegments(text)
  const readable = segments
    .map((segment) =>
      segment.kind === 'text'
        ? decodeEntities(segment.text)
        : segment.kind === 'link' && segment.text !== segment.url
          ? `${segment.text} (${segment.url})`
          : segment.text
    )
    .join('')
  const drawn: string[] = []
  // Text and unlinked labels join into one run, so a marker split across them is found too.
  let typed = ''
  for (const segment of segments) {
    if (segment.kind === 'text' || segment.kind === 'plain') {
      typed += segment.kind === 'text' ? segment.text : escapeMarkdown(segment.text)
      continue
    }
    drawn.push(
      breakTypedMarker(typed),
      segment.kind === 'link'
        ? linkMarkdown(segment.url, segment.text)
        : `[${escapeMarkdown(segment.text)}](<${SLACK_MENTION_HREF}>)`
    )
    typed = ''
  }
  drawn.push(breakTypedMarker(typed))
  const markdown = slackBoldAsMarkdown(fencesOnOwnLines(drawn.join('')))
  return readable === text && markdown === text ? null : { text: readable, markdown }
}
