import { TEAMS_ID_PATTERN } from '../connector-bot-teams-contract'
import type { ConnectorMessageAsker } from '../connector-message-asker'
import { PLUGIN_TAG, pluginTagId } from './plugin-chat-tags'
import { adjacentSlackText, slackTokenSegment, type SlackPeople } from './slack-message-markup'
import { TEAMS_TAG } from './teams-tags'

/** A parsed markdown node, as much of mdast as this reads. */
type MarkdownNode = { type: string; value?: string; url?: string; children?: MarkdownNode[] }

// Mentions (by a Slack, Feishu/Lark or Discord id), channels, user groups and broadcasts; other
// `<…>` text stays as written. As the cloud reads them, a label never holds `<`, `>`, `|`, a backtick or a backslash once decoded; a token
// whose label does stays as written.
const SLACK_BODY = String.raw`(?:@(?:[UW][A-Z0-9]+|ou_\w+|\d{17,19})|#[CG][A-Z0-9]+|!subteam\^[A-Z0-9]+|!(?:here|channel|everyone))(?:\|[^<>|\x60\\]*)?`
const MENTION_TOKEN = new RegExp(`<(${SLACK_BODY})>`, 'g')
// In a Teams chat only: anywhere else such an id in a tag is ordinary text.
const TEAMS_TOKEN = new RegExp(`<(${TEAMS_TAG})>`, 'g')
const EVERY_TOKEN = new RegExp(`<(${SLACK_BODY}|${TEAMS_TAG})>|${PLUGIN_TAG.source}`, 'g')
// The apps whose bots write `<@id>`.
const TAGGED_SOURCES = new Set<string>(['slack', 'lark', 'discord', 'plugin'])
// A plugin's people are kept as `person:…`, and such a chat has no signs but the plugin's own.
const tokenIn = (people: SlackPeople | null): RegExp =>
  people?.keys().next().value?.startsWith('person:') ? PLUGIN_TAG : MENTION_TOKEN
const LEADING_TOKEN = new RegExp(`^${MENTION_TOKEN.source}`)
// Raw HTML keeps a label's entities; decoded, these are characters a label never holds.
const ENCODED_BRACKET = /&(?:lt|gt);/
const CODE_SPAN = /(`+)([\s\S]*?[^`])\1(?!`)/g
// `<@U…|a@b.com>`: markdown links the email, leaving `<@U…|` and `>` around it.
const OPEN_MENTION = /<@(?:[UW][A-Z0-9]+|ou_\w+)\|[^<>|`\\]*$/
const BLOCK_PARENTS = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition'])

// A Teams chat where no name is known still draws its tags, as @user.
const NOBODY: SlackPeople = new Map()

export type AskedMessage = { asker?: Pick<ConnectorMessageAsker, 'source' | 'userId' | 'name'> }

const taggedId = ({ source, userId }: Pick<ConnectorMessageAsker, 'source' | 'userId'>): string =>
  source === 'plugin' ? `person:${pluginTagId(userId)}` : userId

/** The people a chat knows, name by user id, by how their tags are written: Teams' ids apart from
 *  Slack's and the like. Null for a kind nobody in the chat asked through, whose tags stay as written. */
export type ChatPeople = { slack: SlackPeople | null; teams: SlackPeople | null }

// A bot's chat with nobody named: a tag of any app reads as `@user`.
const UNNAMED_CHAT_PEOPLE: ChatPeople = { slack: NOBODY, teams: NOBODY }

/** The people a chat knows, as read from its messages so far. */
type SlackPeopleScan = {
  first: AskedMessage | undefined
  scanned: number
  people: ChatPeople | null
}

/** Adds names to `known`, which a rendered chat may be using: copied, once, only when one is new. */
function namesAfter(known: SlackPeople | null) {
  let updated: Map<string, string> | null = null
  return {
    add: (id: string, name: string): void => {
      if ((updated ?? known)?.get(id) !== name) {
        updated ??= new Map(known ?? [])
        updated.set(id, name)
      }
    },
    names: (): SlackPeople | null => updated ?? known
  }
}

/** The people a chat knows: the askers on its messages; null when none. Given the scan of an
 *  earlier array of the same chat, reads only messages added since (and the last, which may still be
 *  growing), and keeps the same people while no one new appears. */
function scanSlackPeople(
  messages: readonly AskedMessage[],
  previous: SlackPeopleScan | null = null
): SlackPeopleScan {
  const grows =
    previous !== null && messages[0] === previous.first && messages.length >= previous.scanned
  const known = grows ? previous.people : null
  const inSlack = namesAfter(known?.slack ?? null)
  const inTeams = namesAfter(known?.teams ?? null)
  let fromTeams = false
  for (let i = grows ? Math.max(previous.scanned - 1, 0) : 0; i < messages.length; i++) {
    const asker = messages[i]!.asker
    fromTeams ||= asker?.source === 'teams'
    if (asker?.name && TAGGED_SOURCES.has(asker.source)) {
      inSlack.add(taggedId(asker), asker.name)
    } else if (asker?.name && asker.source === 'teams') {
      inTeams.add(asker.userId, asker.name)
    }
  }
  const slack = inSlack.names()
  const teams = inTeams.names() ?? (fromTeams ? NOBODY : null)
  const same = slack === (known?.slack ?? null) && teams === (known?.teams ?? null)
  return {
    first: messages[0],
    scanned: messages.length,
    people: same ? known : { slack, teams }
  }
}

// The last scan of each chat, keyed by its first loaded message: a chat's arrays keep that object.
const lastScans = new WeakMap<AskedMessage, SlackPeopleScan>()

/** `scanSlackPeople` against this chat's last scan: the same map back while no one new appears.
 *  `askers`: the host's list, for people whose messages aren't loaded. */
export function slackPeopleOf(
  messages: readonly AskedMessage[],
  askers: readonly AskedMessage[] = [],
  inBotChat = false
): ChatPeople | null {
  const rows = askers.length > 0 ? [...askers, ...messages] : messages
  const unnamed = inBotChat ? UNNAMED_CHAT_PEOPLE : null
  // By message: loading older ones changes it, so their askers are read too.
  const first = messages[0] ?? rows[0]
  if (!first) {
    return unnamed
  }
  const scan = scanSlackPeople(rows, lastScans.get(first) ?? null)
  lastScans.set(first, scan)
  return scan.people ?? unnamed
}

function appendTokenNodes(
  value: string,
  people: ChatPeople,
  mention: (text: string) => MarkdownNode,
  nodes: MarkdownNode[]
): void {
  const tokens = people.teams ? (people.slack ? EVERY_TOKEN : TEAMS_TOKEN) : tokenIn(people.slack)
  let last = 0
  for (const match of value.matchAll(tokens)) {
    if (match.index > last) {
      nodes.push({ type: 'text', value: value.slice(last, match.index) })
    }
    const body = match[1] ?? match[2]!
    const segment = ENCODED_BRACKET.test(body)
      ? null
      : slackTokenSegment(
          match[0],
          body,
          TEAMS_ID_PATTERN.test(body.slice(1)) ? people.teams : people.slack
        )
    nodes.push(
      segment?.kind === 'mention'
        ? mention(segment.text)
        : { type: 'text', value: segment?.text ?? match[0] }
    )
    last = match.index + match[0].length
  }
  if (last < value.length) {
    nodes.push({ type: 'text', value: value.slice(last) })
  }
}

function tokenNodes(
  value: string,
  people: ChatPeople,
  mention: (text: string) => MarkdownNode
): MarkdownNode[] {
  const nodes: MarkdownNode[] = []
  appendTokenNodes(value, people, mention, nodes)
  return nodes
}

// A line that starts with `<!here>` parses as one raw HTML block, which the chat would drop: it reads
// as text instead, its mentions and `code` spans drawn, anything else as written.
function htmlLineNodes(
  html: string,
  people: ChatPeople,
  mention: (text: string) => MarkdownNode
): MarkdownNode[] {
  const nodes: MarkdownNode[] = []
  let last = 0
  for (const match of html.matchAll(CODE_SPAN)) {
    appendTokenNodes(html.slice(last, match.index), people, mention, nodes)
    nodes.push({ type: 'inlineCode', value: match[2]!.replace(/^ (.*) $/s, '$1') })
    last = match.index + match[0].length
  }
  appendTokenNodes(html.slice(last), people, mention, nodes)
  return nodes
}

function plainText(node: MarkdownNode): string {
  return node.value ?? node.children?.map(plainText).join('') ?? ''
}

// Puts a mention markdown split around an email link back into one text node.
function joinEmailMentions(children: MarkdownNode[]): MarkdownNode[] {
  const joined: MarkdownNode[] = []
  for (let i = 0; i < children.length; i++) {
    const link = children[i]!
    if (link.type !== 'link' || !link.url?.startsWith('mailto:')) {
      joined.push(link)
      continue
    }
    const before = adjacentSlackText(joined.at(-1), -1)
    const after = adjacentSlackText(children[i + 1], 0)
    if (before && OPEN_MENTION.test(before.value ?? '') && after?.value?.startsWith('>')) {
      before.value = `${before.value}${plainText(link)}>`
      after.value = after.value.slice(1)
      continue
    }
    joined.push(link)
  }
  return joined
}

/** Draws Slack's `<@U…>`-style tokens, and Teams' in a chat from Teams, in parsed chat markdown as names. Runs on the parsed tree, so
 *  code, inline code and math keep them as written. */
export function showSlackMentionTokens(
  node: MarkdownNode,
  people: ChatPeople,
  mention: (text: string) => MarkdownNode
): void {
  if (!node.children) {
    return
  }
  const { slack } = people
  node.children = (slack ? joinEmailMentions(node.children) : node.children).flatMap((child) => {
    if (child.type === 'text' && child.value !== undefined) {
      return tokenNodes(child.value, people, mention)
    }
    // `<!here>` and `<!subteam^…>` parse as HTML; at a line's start, the whole line does.
    if (slack && child.type === 'html' && LEADING_TOKEN.test(child.value ?? '')) {
      const nodes = htmlLineNodes(child.value!, people, mention)
      return BLOCK_PARENTS.has(node.type) ? [{ type: 'paragraph', children: nodes }] : nodes
    }
    showSlackMentionTokens(child, people, mention)
    return [child]
  })
}
