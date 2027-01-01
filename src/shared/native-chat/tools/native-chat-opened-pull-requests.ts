import { findGitSubcommandIndex } from '../../git/commands/git-command-classification'
import { parseGitHubIssueOrPRLink, type RepoSlug } from '../../github/repositories/links'
import { parseGitLabIssueOrMRLink, type ProjectSlug } from '../../new-workspace/gitlab-links'
import type { NativeChatMessage } from '../native-chat-types'
import { shellHeredocs, withoutHeredocBodyLines } from './native-chat-shell-heredocs'
import { nativeChatToolCallScript } from './native-chat-tool-call-script'
import { pairToolBlocks } from './native-chat-tool-pairs'

export type NativeChatOpenedPullRequest =
  | { provider: 'github'; url: string; slug: RepoSlug; number: number }
  | { provider: 'gitlab'; url: string; slug: ProjectSlug; number: number }

type Provider = NativeChatOpenedPullRequest['provider']

// gh accepts a repository before either subcommand, as well as after the verb.
const GH_REPO = String.raw`(?:(?:-R[ \t]*|--repo(?:[ \t]+|=))[^\s;&|()<>]+[ \t]+)?`
const GH_PR = String.raw`\bgh[ \t]+${GH_REPO}pr[ \t]+${GH_REPO}`

const CREATE_COMMANDS: readonly { provider: Provider; command: RegExp }[] = [
  { provider: 'github', command: new RegExp(String.raw`${GH_PR}create\b`, 'u') },
  { provider: 'gitlab', command: /\bglab\s+mr\s+create\b/u }
]

// Where a shell starts a command, past `NAME=value` assignments and wrappers like `timeout 60`.
// A create command anywhere else, as in `echo "gh pr create"`, is text, not a command that runs.
export const COMMAND_START =
  '(?:^|[;&|({`\\n]|\\b(?:do|then|else)\\s)\\s*(?:(?:\\w+=\\S*|env|time|nohup|timeout\\s+\\S+)\\s+)*'
const CREATE_RUNS = CREATE_COMMANDS.map(({ provider, command }) => ({
  provider,
  command,
  // The subcommand must end its shell word: `gh pr create#x` runs another one.
  run: new RegExp(`${COMMAND_START}${command.source}(?=$|[\\s;&|)])`, 'gu')
}))
// Quoted strings, comments and escaped characters (`\;`) are text a command carries, not commands
// it runs. Escapes count too: `printf x \; gh pr create` runs only printf.
const QUOTED_OR_COMMENT = /'[^']*'|"(?:\\[\s\S]|[^"\\])*"|(?<=^|[\s;&|(])#[^\n]*|\\\n|\\[\s\S]/gmu
// Commands that print other change requests' URLs, so output beside them proves nothing.
const LISTS_CHANGE_REQUESTS = new RegExp(
  String.raw`${GH_PR}(?:list|status)\b|\b(?:gh\s+(?:search\s+prs|api)|glab\s+(?:mr\s+list|api))\b`,
  'u'
)
const URL_LINE = /^[ \t]*(https?:\/\/\S+)[ \t]*$/gmu
export function pullRequestCreateProviders(code: string) {
  return new Set(
    CREATE_RUNS.filter(({ run }) => code.match(run) !== null).map(({ provider }) => provider)
  )
}

function createCounts(code: string): Record<Provider, number> {
  const counts = { github: 0, gitlab: 0 }
  for (const { provider, run } of CREATE_RUNS) {
    counts[provider] += code.match(run)?.length ?? 0
  }
  return counts
}

/** The commands a script runs, without the text it carries. */
export function shellCode(script: string): string {
  return withoutHeredocBodyLines(script).replace(QUOTED_OR_COMMENT, (text) =>
    // A line continuation (backslash-LF) joins lines, as the shell removes it; any other text,
    // including a backslash before CR, becomes one word.
    text === '\\\n' ? '' : "''"
  )
}

// Redirections outside quotes: an fd copy or close (`2>&1`, `>&2`, `<&-`), or a file target
// (`>out`, `2>>log`, `&>log`, `>|f`, `< in`). Quoted text and escapes match first and stay.
const FD = '(?:(?<=^|\\s)\\d+)?'
const TARGET = `(?:[^\\s;&|<>()'"\\\\]|\\\\[\\s\\S]|'[^']*'|"(?:\\\\[\\s\\S]|[^"\\\\])*")+`
const TEXT_OR_REDIRECTION = new RegExp(
  `(${QUOTED_OR_COMMENT.source})|${FD}[<>]&(?:\\d+|-)(?=$|\\s)|(?:${FD}(?:>>|>\\||<>|>|<)|&>>|&>)\\s*${TARGET}`,
  'gmu'
)

/** A command with its unquoted redirections removed, so `git push 2>&1` reads as `git push`. */
export function withoutShellRedirections(command: string): string {
  return command.replace(TEXT_OR_REDIRECTION, (match, text: string | undefined) =>
    text === undefined ? ' ' : match
  )
}

/** Where a script's commands sit between the separators outside quotes. */
function shellSegmentRanges(script: string): { start: number; end: number }[] {
  const segments: { start: number; end: number }[] = []
  let start = 0
  let quote: string | null = null
  for (let index = 0; index < script.length; index++) {
    const char = script[index]
    if (quote !== null) {
      if (char === '\\' && quote === '"') {
        index++
      } else if (char === quote) {
        quote = null
      }
      continue
    }
    // Comments run to the line end so apostrophes or separators inside them cannot skew splitting.
    if (char === '#' && (index === 0 || /[\s;&|(]/u.test(script[index - 1]!))) {
      const lineEnd = script.indexOf('\n', index + 1)
      if (lineEnd === -1) {
        break
      }
      index = lineEnd - 1
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
    }
    if (char === '\\') {
      // A `#` right after an escape is still inside its word.
      index += script[index + 2] === '#' ? 2 : 1
      continue
    }
    const pair = script.slice(index, index + 2)
    // Keep redirects such as `2>&1` and `&>>log` with the command they belong to.
    if (pair === '>|' || pair === '>&' || pair === '<&' || pair === '&>') {
      index++
      continue
    }
    if (char === '&' || char === ';' || char === '|' || char === '\n') {
      segments.push({ start, end: index })
      if (pair === '&&' || pair === '||' || pair === '|&') {
        index++
      }
      start = index + 1
    }
  }
  segments.push({ start, end: script.length })
  return segments
}

/** A script split at command separators that sit outside quotes. */
export function shellSegments(script: string): string[] {
  return shellSegmentRanges(script).map(({ start, end }) => script.slice(start, end))
}

const WHITESPACE = /\s+/u
// Code without this word can't push, so it skips the costlier command split and word scan.
const PUSH_WORD = /\bpush\b/u

/** Index of the `push` subcommand after a command's `git`, past its global options; -1 if none. */
export function gitPushIndex(words: readonly string[]): number {
  const git = words.indexOf('git')
  if (git === -1) {
    return -1
  }
  const offset = findGitSubcommandIndex(words.slice(git + 1))
  const subcommand = git + 1 + offset
  return offset !== -1 && words[subcommand] === 'push' ? subcommand : -1
}

/** One pull request however its URL was printed (`/pull/12` and `/pull/12/files`). */
export function nativeChatOpenedPullRequestKey(pullRequest: NativeChatOpenedPullRequest): string {
  const repo =
    pullRequest.provider === 'github'
      ? `${pullRequest.slug.host ?? 'github.com'}/${pullRequest.slug.owner}/${pullRequest.slug.repo}`
      : `${pullRequest.slug.host}/${pullRequest.slug.path}`
  return `${pullRequest.provider}:${repo.toLowerCase()}#${pullRequest.number}`
}

function parseChangeRequestUrl(url: string): NativeChatOpenedPullRequest | null {
  const github = parseGitHubIssueOrPRLink(url)
  if (github?.type === 'pr') {
    return { provider: 'github', url, slug: github.slug, number: github.number }
  }
  const gitlab = parseGitLabIssueOrMRLink(url)
  return gitlab?.type === 'mr'
    ? { provider: 'gitlab', url, slug: gitlab.slug, number: gitlab.number }
    : null
}

// gh pr create prints the existing URL on its own line, just like a successful create.
export const GH_EXISTING_PR = /^a pull request for branch "\S+" into branch "\S+" already exists:$/u
const PR_OUTPUT = new RegExp(
  String.raw`(?:(${GH_EXISTING_PR.source})[\r\n\u2028\u2029]+)?${URL_LINE.source}`,
  'gmu'
)

type ChangeRequestLine = NativeChatOpenedPullRequest & { existing?: string }

export function* changeRequestsInOutput(text: string): Generator<ChangeRequestLine> {
  for (const [, duplicate, url = ''] of text.matchAll(PR_OUTPUT)) {
    const parsed = parseChangeRequestUrl(url)
    if (parsed) {
      yield duplicate && parsed.provider === 'github' ? { ...parsed, existing: duplicate } : parsed
    }
  }
}

/**
 * The pull requests a shell command opened: URLs on lines of their own in the output of a command
 * that runs a host's create command. One the command also names, as `gh pr view 12` does, existed
 * before it ran. More URLs than create commands means something else printed some, such as
 * `gh pr list`, so none are taken.
 */
export function pullRequestsOpenedBy(
  script: string,
  output: string
): NativeChatOpenedPullRequest[] {
  if (!isPullRequestCreateScript(script)) {
    return []
  }
  const code = shellCode(script)
  const remaining = createCounts(code)
  if (!remaining.github && !remaining.gitlab) {
    return []
  }
  const { code: bodyless, bodies } = shellHeredocs(script)
  const otherCommands: string[] = []
  for (const { start, end } of shellSegmentRanges(bodyless)) {
    const segment = bodyless.slice(start, end)
    const command = shellCode(segment)
    if (pullRequestCreateProviders(command).size > 0) {
      continue
    }
    if (LISTS_CHANGE_REQUESTS.test(command)) {
      return []
    }
    otherCommands.push(segment)
    // A body goes with the command that declared it: what `cat <<EOF` prints, unlike a create's.
    for (const body of bodies) {
      if (body.operatorAt >= start && body.operatorAt < end) {
        otherCommands.push(body.text)
      }
    }
  }
  const otherScript = otherCommands.join('\n')
  const results = new Map<string, NativeChatOpenedPullRequest>()
  const existing = new Set<string>()
  for (const parsed of changeRequestsInOutput(output)) {
    // Only the host whose create command ran can have printed a new change request.
    if (!remaining[parsed.provider]) {
      continue
    }
    const named = new RegExp(`(?:^|(?<=[\\s#/=("']))${parsed.number}(?=$|[\\s);&|/"'])`, 'u')
    // A lookup can name a real duplicate. A pasted diagnostic also names its branch message.
    if (named.test(otherScript) && (!parsed.existing || otherScript.includes(parsed.existing))) {
      continue
    }
    // A duplicate accounts for a create attempt even when a later command prints its URL again.
    const key = nativeChatOpenedPullRequestKey(parsed)
    if (parsed.existing) {
      existing.add(key)
      remaining.github--
    } else if (!existing.has(key) && !results.has(key)) {
      results.set(key, parsed)
    }
  }
  // When every create reported a duplicate, earlier URLs were lookups.
  const opened = [...results.values()].filter((pr) => remaining[pr.provider] > 0)
  const github = opened.filter((pr) => pr.provider === 'github').length
  return github > remaining.github || opened.length - github > remaining.gitlab ? [] : opened
}

// Commands after which a pull request's title, counts or state may have changed.
const CHANGES_PULL_REQUEST = new RegExp(
  String.raw`${GH_PR}(?:merge|edit|close|reopen|ready)\b|\b(?:git\s+push|glab\s+mr\s+(?:merge|update|close|reopen))\b`,
  'u'
)

/** Also `git push` behind git's global options, as in `git -C <dir> push`. */
function changesPullRequest(code: string): boolean {
  return (
    CHANGES_PULL_REQUEST.test(code) ||
    (PUSH_WORD.test(code) &&
      shellSegments(code).some((segment) => gitPushIndex(segment.trim().split(WHITESPACE)) !== -1))
  )
}

export type NativeChatTurnOpenedPullRequests = {
  byTurn: ReadonlyMap<string, readonly NativeChatOpenedPullRequest[]>
  /** Create commands' results cut to a head; their full text decides what they opened. */
  clippedCreateOutputs: readonly string[]
  /** The newest finished command that may have changed a pull request, so cards reread it. */
  latestChangeKey: string | undefined
}

/** What one message's own commands did; a message's blocks never change once written. */
type MessageEvidence = {
  opened: readonly NativeChatOpenedPullRequest[]
  clipped: readonly string[]
  changeKey: string | undefined
}

/** Reused across transcript updates so a streaming reply rescans only rows that changed. */
export type NativeChatOpenedPullRequestsCache = WeakMap<NativeChatMessage, MessageEvidence>

function messageEvidence(
  message: NativeChatMessage,
  fullOutputs: ReadonlyMap<string, string | null> | undefined
): MessageEvidence {
  const opened: NativeChatOpenedPullRequest[] = []
  const clipped: string[] = []
  let changeKey: string | undefined
  for (const [pairIndex, { call, result }] of pairToolBlocks(message.blocks).entries()) {
    // A failed call still opened its pull request when it printed one, as in
    // `gh pr create && gh pr checks --watch` with a failing check.
    if (!call || !result || call.state === 'running') {
      continue
    }
    const script = nativeChatToolCallScript(call.name, call.input)
    // Only a line continuation can join parts of a command word when stripping shell text.
    if (!script || !/gh|glab|push|\\\n/u.test(script)) {
      continue
    }
    const creates = isPullRequestCreateScript(script)
    if (creates || changesPullRequest(shellCode(script))) {
      changeKey = `${message.id}:${pairIndex}`
    }
    if (!creates || result.incompletePrEvidence) {
      continue
    }
    let output = result.output
    if (result.fullOutputItemId) {
      const whole = fullOutputs?.get(result.fullOutputItemId)
      if (whole === undefined) {
        // Evidence past the clipped head can add a pull request or disqualify one; wait for it.
        clipped.push(result.fullOutputItemId)
        continue
      }
      // Null: the host can't give it whole, so the head is all the evidence there is.
      output = whole ?? result.output
    }
    opened.push(...pullRequestsOpenedBy(script, commandOutputText(output)))
  }
  return { opened, clipped, changeKey }
}

/** Pull requests each turn's own commands opened, in the order they were opened. A partly loaded
 *  turn shows none until its create call is loaded. */
export function nativeChatTurnOpenedPullRequests(
  messages: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  options: {
    partialTurnKey?: string
    /** Clipped results read whole, by `fullOutputItemId`; null when the host can't. */
    fullOutputs?: ReadonlyMap<string, string | null>
    /** Valid for one `fullOutputs`; pass a new one when it changes. */
    cache?: NativeChatOpenedPullRequestsCache
  } = {}
): NativeChatTurnOpenedPullRequests {
  const byTurn = new Map<string, NativeChatOpenedPullRequest[]>()
  const clippedCreateOutputs: string[] = []
  let latestChangeKey: string | undefined
  for (const [index, message] of messages.entries()) {
    let evidence = options.cache?.get(message)
    if (!evidence) {
      evidence = messageEvidence(message, options.fullOutputs)
      options.cache?.set(message, evidence)
    }
    latestChangeKey = evidence.changeKey ?? latestChangeKey
    const turnKey = turnKeys[index]
    if (!turnKey || turnKey === options.partialTurnKey) {
      continue
    }
    clippedCreateOutputs.push(...evidence.clipped)
    for (const pullRequest of evidence.opened) {
      const list = byTurn.get(turnKey) ?? []
      const key = nativeChatOpenedPullRequestKey(pullRequest)
      if (!list.some((known) => nativeChatOpenedPullRequestKey(known) === key)) {
        list.push(pullRequest)
      }
      byTurn.set(turnKey, list)
    }
  }
  return { byTurn, clippedCreateOutputs, latestChangeKey }
}

/** Older Codex transcripts keep a command's output as JSON (`{"output": "...", "metadata": ...}`). */
function commandOutputText(output: string): string {
  if (!output.startsWith('{')) {
    return output
  }
  try {
    const parsed: unknown = JSON.parse(output)
    return parsed !== null &&
      typeof parsed === 'object' &&
      'output' in parsed &&
      typeof parsed.output === 'string'
      ? parsed.output
      : output
  } catch {
    return output
  }
}

/** Whether a row ran a host's create command, before its output (maybe clipped) says what opened. */
export function nativeChatRowRunsPullRequestCreate(message: NativeChatMessage): boolean {
  return message.blocks.some((block) => {
    if (block.type !== 'tool-call' || block.state === 'running') {
      return false
    }
    const script = nativeChatToolCallScript(block.name, block.input)
    return (
      !!script &&
      isPullRequestCreateScript(script) &&
      pullRequestCreateProviders(shellCode(script)).size > 0
    )
  })
}

export function isPullRequestCreateScript(script: string): boolean {
  // A quoted repository expression is one word, and a continuation can split the command.
  const code =
    script.includes('\\\n') || (script.includes('create') && /-R|--repo/u.test(script))
      ? shellCode(script)
      : script
  return CREATE_COMMANDS.some(({ command }) => command.test(code))
}
