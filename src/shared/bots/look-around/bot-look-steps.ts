// A look's steps as Up next shows them while it runs: its connector reads named by place, any
// other tool call as the chat's own row would name it.
import type {
  NativeChatMessage,
  NativeChatToolCallBlock,
  NativeChatToolResultBlock
} from '../../native-chat/native-chat-types'
import { pairToolBlocks } from '../../native-chat/tools/native-chat-tool-pairs'
import { nativeChatFullCommand } from '../../native-chat/tools/native-chat-tool-input-text'
import { suggestionLinkLabel, suggestionSource, type SuggestionSource } from './bot-look-around'

export type LookStepState = 'running' | 'done' | 'failed'

/** `position` is the step's place in the look, steady as later steps arrive. */
export type LookStep = { position: number } & (
  | {
      kind: 'read' | 'find' | 'check' | 'connections'
      /** The place or query as the owner would name it; empty for a Slack ref, which names no channel. */
      target: string
      source?: SuggestionSource
      /** A Slack ref to a thread, not a channel. */
      thread?: true
      state: LookStepState
    }
  | {
      kind: 'tool'
      call: NativeChatToolCallBlock
      result?: NativeChatToolResultBlock
      source?: SuggestionSource
      state: LookStepState
    }
)

/** Shown while a look runs; older steps scroll off. */
export const LOOK_STEPS_SHOWN = 8

type ReadVerb = 'read' | 'find' | 'check'

/** Flags whose value names the place or query itself, beside any positional word. */
const TARGET_FLAGS: Record<ReadVerb, ReadonlySet<string>> = {
  read: new Set(['--ref', '--id']),
  find: new Set(['--search', '--query']),
  check: new Set(['--ref'])
}

/** Other flags that take a value, so the value isn't read as the place. */
const VALUE_FLAGS = new Set(['--limit', '--before', '--workspace', '--depth'])

/** Flags that make a read join, save a file or show a card, so its row stays the raw command. */
const WRITE_FLAG = /^--(?:join|download|out|offer)(?:=|$)/

const CONNECTIONS_COMMANDS = new Set([
  'bot connectors',
  'connector capabilities',
  'connector places'
])

/** Each `orca <command> <verb>` read a look may run; `positional: false` takes only its flag (`--query`). */
const ORCA_READS: Record<
  string,
  { kind: ReadVerb; source?: SuggestionSource; positional?: false }
> = {
  'slack find': { kind: 'find', source: 'slack' },
  'slack read': { kind: 'read', source: 'slack' },
  'slack check': { kind: 'check', source: 'slack' },
  'discord read': { kind: 'read' },
  'lark find': { kind: 'find' },
  'lark read': { kind: 'read' },
  'telegram find': { kind: 'find' },
  'linear issue': { kind: 'read', source: 'linear' },
  'linear search': { kind: 'find', source: 'linear' },
  'linear list-issues': { kind: 'find', source: 'linear', positional: false },
  'connector read': { kind: 'read' },
  'connector find': { kind: 'find' },
  'connector check': { kind: 'check' }
}

/** The words of one plain command, or null when it chains, pipes, backgrounds or redirects more than errors. */
function singleCommandWords(command: string): string[] | null {
  // Quoted parts join the word they touch, as in `--search='deploy bug'`.
  const words =
    command
      .trim()
      .match(/2>(?:&1|\/dev\/null)(?!\S)|(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s;&|<>])+|[;&|<>\n]/g)
      ?.filter((word) => word !== '2>&1' && word !== '2>/dev/null') ?? []
  if (words.some((word) => /^[;&|<>\n]$/.test(word))) {
    return null
  }
  return words.map((word) =>
    word.replace(
      /"((?:\\.|[^"\\])*)"|'([^']*)'|\\./g,
      (part, double?: string, single?: string) => double ?? single ?? part
    )
  )
}

/** Where a Slack ref, link, Linear key or `owner/repo#12` lives, and its short name. */
function placeOf(
  place: string,
  fallbackSource?: SuggestionSource
): { target: string; source?: SuggestionSource; thread?: true } {
  if (/^https?:\/\//i.test(place)) {
    const source = suggestionSource(place) ?? fallbackSource
    return { target: suggestionLinkLabel(place), ...(source ? { source } : {}) }
  }
  if (place.startsWith('slack:')) {
    // A thread ref has a part past the channel.
    return {
      target: '',
      source: 'slack',
      ...(place.split(':').length > 3 ? { thread: true as const } : {})
    }
  }
  if (place.startsWith('#')) {
    return { target: place, source: 'slack' }
  }
  if (/^[A-Z][A-Z0-9]*-\d+$/.test(place)) {
    return { target: place, source: 'linear' }
  }
  const github = /^[\w.-]+\/([\w.-]+)#(\d+)$/.exec(place)
  return github
    ? { target: `${github[1]}#${github[2]}`, source: 'github' }
    : { target: place, ...(fallbackSource ? { source: fallbackSource } : {}) }
}

function findTarget(
  words: readonly string[],
  targetFlags: ReadonlySet<string>,
  positional: boolean
): string | undefined {
  for (let index = 0; index < words.length; index++) {
    const word = words[index]!
    const eq = word.indexOf('=')
    const flag = eq > 0 ? word.slice(0, eq) : word
    if (targetFlags.has(flag)) {
      if (eq > 0) {
        return word.slice(eq + 1) || undefined
      }
      const value = words[index + 1]
      return value && !value.startsWith('-') ? value : undefined
    }
    if (VALUE_FLAGS.has(word)) {
      index++
    } else if (positional && !word.startsWith('-')) {
      return word
    }
  }
  return undefined
}

type ConnectorStep = Omit<
  Extract<LookStep, { kind: 'read' | 'find' | 'check' | 'connections' }>,
  'position'
>

function connectorStep(command: string, state: LookStepState): ConnectorStep | null {
  const words = singleCommandWords(command)
  if (!words || !/orca/i.test(words[0] ?? '') || words.some((word) => WRITE_FLAG.test(word))) {
    return null
  }
  const pair = `${words[1]} ${words[2]}`
  if (CONNECTIONS_COMMANDS.has(pair)) {
    return { kind: 'connections', target: '', state }
  }
  const read = Object.hasOwn(ORCA_READS, pair) ? ORCA_READS[pair] : undefined
  const place =
    read && findTarget(words.slice(3), TARGET_FLAGS[read.kind], read.positional !== false)
  if (!read || !place?.trim()) {
    return null
  }
  return read.kind === 'find'
    ? { kind: 'find', target: place, ...(read.source ? { source: read.source } : {}), state }
    : { kind: read.kind, ...placeOf(place, read.source), state }
}

/** The look's tool calls in order, each with its state from the call or its result. */
export function lookSteps(messages: readonly NativeChatMessage[]): LookStep[] {
  const pairs = pairToolBlocks(messages.flatMap((message) => message.blocks))
  const steps: LookStep[] = []
  for (const { call, result } of pairs) {
    if (!call) {
      continue
    }
    const state: LookStepState =
      call.state === 'failed' || result?.isError === true
        ? 'failed'
        : call.state === 'completed' || result !== undefined
          ? 'done'
          : 'running'
    const command = nativeChatFullCommand(call.input)
    const connector = command ? connectorStep(command, state) : null
    if (connector) {
      steps.push({ ...connector, position: steps.length })
      continue
    }
    const github = command !== null && /^gh\s/.test(command)
    steps.push({
      position: steps.length,
      kind: 'tool',
      call,
      ...(result ? { result } : {}),
      ...(github ? { source: 'github' as const } : {}),
      state
    })
  }
  return steps
}
