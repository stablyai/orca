/** A piece of a Slack message as the chat shows it. `text` is the message's own words, markdown as
 *  typed (Slack's `&lt;` escapes included, which markdown shows as `<`); `code` is a span or block
 *  with its backticks and escapes, any `<…>` in it read as its text; the rest come from one `<…>`,
 *  their text taken from labels and never trusted. */
export type SlackMarkupSegment =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'mention'; text: string }
  | { kind: 'plain'; text: string }
  | { kind: 'link'; url: string; text: string }

/** Slack people a chat knows, name by user id. */
export type SlackPeople = ReadonlyMap<string, string>

// A token holds no `<` or `>`; Slack escapes those inside it.
const LABELLED_TOKEN = '<[^<>|]+\\|[^<>]*>'
/** Code up to its closing backticks, which a token's label never holds. */
function codeOf(character: string): string {
  return `(?:${LABELLED_TOKEN}|(?!${LABELLED_TOKEN})${character})+?`
}
const LIST_OR_HEADING_MARKER = '(?:[-*]+|\\+|#{1,6}|\\d{1,9}[.)])(?=\\s|$)'
// Markdown lets inline code wrap within a paragraph, so never over a blank line or into another block.
const WRAPPING_CHARACTER = `(?:[^\`\\n]|\\n(?![ \\t]*(?:\\n|$|\`\`\`|${LIST_OR_HEADING_MARKER})))`
function wrappedCode(fence: string): string {
  return `(?<![\`\\\\])${fence}(?!\`)${codeOf(WRAPPING_CHARACTER)}${fence}(?!\`)`
}
// Else the closing backtick belongs to code on its own line, and the opening one is a stray.
const PAIRED_REST_OF_LINE = '(?=[^`\\n]*(?:`[^`\\n]*`[^`\\n]*)*(?:\\n|$))'
const TOKEN_OR_CODE = new RegExp(
  [
    '<([^<>]+)>',
    `(?<!\`)(\`{4,})(?!\`)${codeOf('[^]')}\\2(?!\`)`,
    `\`\`\`${codeOf('[^]')}\`\`\``,
    `\`\`${codeOf('[^`\\n]')}\`\``,
    wrappedCode('``'),
    `\`${codeOf('[^`\\n]')}\``,
    `${wrappedCode('`')}${PAIRED_REST_OF_LINE}`
  ].join('|'),
  'g'
)
// A block fenced on its own lines ends at a fence with its own line, not at one inside it.
const TOKEN_OR_FENCED_CODE = new RegExp(
  `\`\`\`(?<=^[ \\t]*\`\`\`)[\\w+#.-]*(?=\\n)[^]*?\\n[ \\t]*\`\`\`(?=[ \\t]*$)|${TOKEN_OR_CODE.source}`,
  'gm'
)
const OWN_LINE_FENCE = /^[ \t]*```[ \t]*$/gm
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

function encodeEntities(text: string): string {
  return text.replace(/[&<>]/g, (char) => (char === '<' ? '&lt;' : char === '>' ? '&gt;' : '&amp;'))
}

// Slack's escapes, and the backticks and backslashes hidden from markdown as entities.
const CODE_ESCAPE = /&(?:lt|gt|amp|#(96|92));/g

/** One pass, so a typed `&#96;` (sent as `&amp;#96;`) stays as typed. */
function decodeCodeEscapes(text: string): string {
  return text.replace(CODE_ESCAPE, (entity, charCode?: string) =>
    charCode ? String.fromCharCode(Number(charCode)) : decodeEntities(entity)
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

/** A label's backticks stay entities, so they cannot close the code around them. */
function codeText(code: string): string {
  return code.replace(TOKEN, (raw, body: string) =>
    encodeEntities(slackTokenSegment(raw, body).text).replaceAll('`', '&#96;')
  )
}

/** A Slack message split at its `<…>` tokens and its code, in order. */
export function slackMarkupSegments(text: string): SlackMarkupSegment[] {
  const segments: SlackMarkupSegment[] = []
  const lastFence = [...text.matchAll(OWN_LINE_FENCE)].at(-1)?.index ?? 0
  let last = 0
  while (last < text.length) {
    // Past the last such fence, each opening one would search the whole rest in vain.
    const pattern = last < lastFence ? TOKEN_OR_FENCED_CODE : TOKEN_OR_CODE
    pattern.lastIndex = last
    const match = pattern.exec(text)
    if (!match) {
      break
    }
    if (match.index > last) {
      segments.push({ kind: 'text', text: text.slice(last, match.index) })
    }
    segments.push(
      match[1] ? slackTokenSegment(match[0], match[1]) : { kind: 'code', text: codeText(match[0]) }
    )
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

const MULTILINE_BLOCK = /^```(?!`)[^]*\n/
const FENCED_ON_OWN_LINES = /^```[\w+#.-]*\n(?:[^]*\n)?[ \t]*```$/
const LEADING_LIST_OR_HEADING_MARKER = new RegExp(`^${LIST_OR_HEADING_MARKER}`)
// Every line of a block takes its indent, so a longer one than a list needs is left as typed.
const BLOCK_INDENT = /^[ \t]{0,12}$/

/** Slack glues a block's fences to its first and last lines, where markdown reads the first line as
 *  a language and misses the closing fence. Gives them their own lines, at the `indent` of the line
 *  the block starts, so it stays in its list item. */
function blockMarkdown(code: string, indent: string): string {
  if (FENCED_ON_OWN_LINES.test(code)) {
    return code
  }
  const body = code
    .slice(3, -3)
    .replace(/^\n/, '')
    .replace(/\n[ \t]*$/, '')
    .split('\n')
    .map((line) => (!line || line.startsWith(indent) ? line : indent + line))
  return `\`\`\`\n${body.join('\n')}\n${indent}\`\`\``
}

/** Words on a block's closing line get a line of their own, where they start no list or heading; an
 *  indented line below the block is no code. */
function textAfterBlock(text: string, indent: string): string {
  if (/^[ \t]*\n/.test(text)) {
    return indent ? text : text.replace(/^([ \t]*\n)(?: {4}| {0,3}\t)[ \t]*/, '$1')
  }
  const words = text
    .replace(/^[ \t]+/, '')
    .replace(
      LEADING_LIST_OR_HEADING_MARKER,
      (marker) => `${marker.slice(0, -1)}&#${marker.charCodeAt(marker.length - 1)};`
    )
  return `\n${indent}${words}`
}

/** A Slack message as plain words for a title or a quoted line: a mention as `@Name`, a channel as
 *  `#name`, a link as its text, and Slack's `&amp;`, `&lt;` and `&gt;` as the characters typed. */
export function slackMarkupPlainText(text: string): string {
  return slackMarkupSegments(text)
    .map((segment) =>
      segment.kind === 'text'
        ? decodeEntities(segment.text)
        : segment.kind === 'code'
          ? decodeCodeEscapes(segment.text)
          : segment.text
    )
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
// The asker's own text never forms the marker: a zero-width joiner breaks it, in the drawn form only.
const TYPED_MARKER = /orca-mention:/gi

function breakTypedMarker(text: string): string {
  return text.replace(TYPED_MARKER, 'orca-mention\u200d:')
}

/** Slack reads a leftover backtick, and a backslash before one, as itself; markdown would re-pair the
 *  code's backticks. */
function escapeStrayCodeSyntax(text: string): string {
  return text.replace(/\\+|`/g, (run, at: number) => {
    const next = text[at + run.length]
    return run === '`' || next === '`' || next === undefined ? escapeMarkdown(run) : run
  })
}

type MarkdownNode = { type: string; value?: string; children?: MarkdownNode[] }

/** Draws the escapes in a Slack message's code as the characters typed. Runs on its parsed drawn form:
 *  decoded any earlier, a message could get out of its code and write HTML. */
export function showSlackCodeEscapes(node: MarkdownNode): void {
  if ((node.type === 'code' || node.type === 'inlineCode') && node.value) {
    node.value = decodeCodeEscapes(node.value)
  }
  node.children?.forEach(showSlackCodeEscapes)
}

function segmentMarkdown(segment: SlackMarkupSegment): string {
  return segment.kind === 'text'
    ? escapeStrayCodeSyntax(breakTypedMarker(segment.text))
    : segment.kind === 'code'
      ? breakTypedMarker(segment.text)
      : segment.kind === 'link'
        ? linkMarkdown(segment.url, segment.text)
        : segment.kind === 'mention'
          ? `[${escapeMarkdown(segment.text)}](<${SLACK_MENTION_HREF}>)`
          : escapeMarkdown(segment.text)
}

function segmentsMarkdown(segments: readonly SlackMarkupSegment[]): string {
  const pieces: string[] = []
  let line = ''
  const add = (piece: string): void => {
    pieces.push(piece)
    const lineStart = piece.lastIndexOf('\n') + 1
    line = lineStart ? piece.slice(lineStart) : line + piece
  }
  // Null unless a block has just ended.
  let blockIndent: string | null = null
  for (const segment of segments) {
    let { text } = segment
    if (blockIndent !== null) {
      if (segment.kind === 'text') {
        text = textAfterBlock(text, blockIndent)
      } else {
        add(`\n${blockIndent}`)
      }
    }
    const isBlock = segment.kind === 'code' && MULTILINE_BLOCK.test(text) && BLOCK_INDENT.test(line)
    blockIndent = isBlock ? line : null
    add(segmentMarkdown({ ...segment, text: isBlock ? blockMarkdown(text, line) : text }))
  }
  return pieces.join('')
}

/** A Slack message in two forms: `text` reads as Slack shows it (copy, titles, previews), with
 *  links as `text (url)`; `markdown` is what the chat draws, its mentions as `SLACK_MENTION_HREF`
 *  links, every label escaped and its code's escapes left to `showSlackCodeEscapes`. Null when the
 *  message holds no token, escape or code block. */
export function slackMarkupShownText(text: string): { text: string; markdown: string } | null {
  if (!/[<&]|```/.test(text)) {
    return null
  }
  const segments = slackMarkupSegments(text)
  if (segments.every((segment) => segment.kind === 'text') && decodeEntities(text) === text) {
    return null
  }
  const readable = segments.map((segment) =>
    segment.kind === 'text'
      ? decodeEntities(segment.text)
      : segment.kind === 'code'
        ? decodeCodeEscapes(segment.text)
        : segment.kind === 'link' && segment.text !== segment.url
          ? `${segment.text} (${segment.url})`
          : segment.text
  )
  return { text: readable.join(''), markdown: segmentsMarkdown(segments) }
}
