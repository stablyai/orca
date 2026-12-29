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
  /<((?:@(?:[UW][A-Z0-9]{2,}|ou_\w+|\d{17,19}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})|#[CG][A-Z0-9]{2,}|!(?:here|channel|everyone)|!subteam\^S[A-Z0-9]+)(?:\|[^<>]*)?)>/g
const SLACK_ID_TOKEN_PROBE = new RegExp(SLACK_ID_TOKEN.source)

/** Whether an agent's words for a thread there tag people as `<@id>`, which a notification must not show. */
export const notifiesWithSlackMentions = (source: string): boolean =>
  source === 'slack' || source === 'teams'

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
  return unmaskMentions(transform(masked), tag, mentions)
}

function unmaskMentions(text: string, tag: string, mentions: readonly string[]): string {
  const tagLen = tag.length
  let index = text.indexOf(tag)
  if (index === -1) {
    return text
  }
  let out = ''
  let cursor = 0
  while (index !== -1) {
    let end = index + tagLen
    while (end < text.length) {
      const code = text.charCodeAt(end)
      if (code < 48 || code > 57) {
        break
      }
      end += 1
    }
    if (end > index + tagLen && end < text.length && text.charCodeAt(end) === 0xe001) {
      const id = Number(text.slice(index + tagLen, end))
      out += text.slice(cursor, index)
      out += mentions[id] ?? ''
      cursor = end + 1
      index = text.indexOf(tag, cursor)
    } else {
      index = text.indexOf(tag, index + 1)
    }
  }
  return out + text.slice(cursor)
}

/** A mention in the drawn form: a link to this marker, which the chat draws as a mention. */
export const SLACK_MENTION_HREF = 'orca-mention:'
// Each character of `orca-mention:` as typed, or as the escape or character reference markdown decodes to it.
const TYPED_MARKER =
  /(?:\\?o|&#0*111;|&#x0*6f;)(?:\\?r|&#0*114;|&#x0*72;)(?:\\?c|&#0*99;|&#x0*63;)(?:\\?a|&#0*97;|&#x0*61;)(?:\\?-|&#0*45;|&#x0*2d;)(?:\\?m|&#0*109;|&#x0*6d;)(?:\\?e|&#0*101;|&#x0*65;)(?:\\?n|&#0*110;|&#x0*6e;)(?:\\?t|&#0*116;|&#x0*74;)(?:\\?i|&#0*105;|&#x0*69;)(?:\\?o|&#0*111;|&#x0*6f;)(?:\\?n|&#0*110;|&#x0*6e;)(\\?:|&#0*58;|&#x0*3a;|&colon;)/gi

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

const LETTER_AT_END = /[\p{Lu}\p{Ll}\p{N}]$/u
const LETTER_AT_START = /^[\p{Lu}\p{Ll}\p{N}]/u

/** File detection can wrap a text run with its links for Find. Its edges remain neighbours. */
export function adjacentSlackText(
  node: MarkdownNode | undefined,
  edge: 0 | -1
): MarkdownNode | undefined {
  const adjacent = node?.type === 'nativeChatFileText' ? node.children?.at(edge) : node
  return adjacent?.type === 'text' ? adjacent : undefined
}

/** Draws Slack's `*bold*`, which Markdown parses as emphasis, as bold; never in a word (`2*3*4`). */
export function showSlackBold(
  node: MarkdownNode,
  isStarred: (emphasis: MarkdownNode) => boolean
): void {
  node.children?.forEach((child, index, siblings) => {
    if (
      child.type === 'emphasis' &&
      // `***both***`, typed as Markdown, is bold already.
      child.children?.[0]?.type !== 'strong' &&
      isStarred(child) &&
      !LETTER_AT_END.test(adjacentSlackText(siblings[index - 1], -1)?.value ?? '') &&
      !LETTER_AT_START.test(adjacentSlackText(siblings[index + 1], 0)?.value ?? '')
    ) {
      child.type = 'strong'
    }
    showSlackBold(child, isStarred)
  })
}

/** A Slack message in two forms: `text` reads as Slack shows it (copy, titles, previews), with
 *  links as `text (url)`; `markdown` is what the chat draws, its mentions as `SLACK_MENTION_HREF`
 *  links, every label escaped, glued code fences on their own lines, and code and bold left to
 *  `showSlackCodeEscapes` and `showSlackBold`. Null when the message has no markup to show. */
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
  const markdown = fencesOnOwnLines(drawn.join(''))
  return readable === text && markdown === text && !text.includes('*')
    ? null
    : { text: readable, markdown }
}
