// Finds the `/command` and skill tokens in a sent message, for desktop and phone to chip.

import type { AgentSessionSlashCommand } from '../../../agent-session/agent-session-wire'
import type { AgentType } from '../../../agent-status/contracts/agent-status-types'
import { getNativeChatAgentProfile } from './native-chat-agent-profiles'
import { sessionReportedSkills } from './native-chat-slash-commands'

/** A parsed markdown node, as much of mdast as this reads. */
type MarkdownNode = { type: string; value?: string; data?: unknown; children?: MarkdownNode[] }

export type NativeChatInvocations = {
  skillPrefix: '/' | '$'
  /** Skill tokens the chat knows, prefix included. */
  skillTokens: ReadonlySet<string>
}

/** Before a chat's skills are known, only a leading `/name` counts. */
export const LEADING_COMMANDS_ONLY: NativeChatInvocations = {
  skillPrefix: '/',
  skillTokens: new Set()
}

// Bounded, so a long pasted run can't make the scan backtrack far.
const TOKEN = /(^|\s)([/$][\p{L}\p{N}_][\p{L}\p{N}_:.-]{0,199})(?![^\s,;!?)])/gu
const COMMAND_NAME = /^\/\p{L}/u
// Lowercase, so a message opening with `$PATH` stays plain.
const DOLLAR_SKILL_NAME = /^\$\p{Ll}/u
const SKIPPED = new Set(['link', 'linkReference'])

export function nativeChatInvocations(
  agent: AgentType | null | undefined,
  reported: readonly AgentSessionSlashCommand[] | undefined
): NativeChatInvocations {
  const skillPrefix = getNativeChatAgentProfile(agent)?.skillPrefix ?? '/'
  const skills = sessionReportedSkills(reported ?? [], agent ?? undefined)
  return { skillPrefix, skillTokens: new Set(skills.map(({ name }) => `${skillPrefix}${name}`)) }
}

function isInvocation(token: string, leads: boolean, known: NativeChatInvocations): boolean {
  return (
    known.skillTokens.has(token) ||
    (leads &&
      (COMMAND_NAME.test(token) || (known.skillPrefix === '$' && DOLLAR_SKILL_NAME.test(token))))
  )
}

function invocationNodes(
  value: string,
  leads: boolean,
  known: NativeChatInvocations,
  chip: (text: string) => MarkdownNode
): MarkdownNode[] | null {
  const nodes: MarkdownNode[] = []
  let last = 0
  for (const match of value.matchAll(TOKEN)) {
    const start = match.index + match[1]!.length
    // A sentence's own full stop or colon is not part of the name.
    const token = match[2]!.replace(/[.:]+$/, '')
    if (!isInvocation(token, leads && start === 0, known)) {
      continue
    }
    if (start > last) {
      nodes.push({ type: 'text', value: value.slice(last, start) })
    }
    nodes.push(chip(token))
    last = start + token.length
  }
  if (last === 0) {
    return null
  }
  if (last < value.length) {
    nodes.push({ type: 'text', value: value.slice(last) })
  }
  return nodes
}

/** Chips a message's leading command and its known skills. Runs on the parsed tree, so code, links
 *  and math keep theirs as written. */
export function showNativeChatInvocations(
  tree: MarkdownNode,
  known: NativeChatInvocations,
  chip: (text: string) => MarkdownNode
): void {
  const first = tree.children?.[0]
  const leading = first?.type === 'paragraph' ? first.children?.[0] : undefined
  const visit = (node: MarkdownNode): void => {
    node.children = node.children?.flatMap((child) => {
      if (child.type === 'text' && child.value !== undefined && !child.data) {
        return invocationNodes(child.value, child === leading, known, chip) ?? [child]
      }
      if (child.children && !SKIPPED.has(child.type)) {
        visit(child)
      }
      return [child]
    })
  }
  visit(tree)
}
