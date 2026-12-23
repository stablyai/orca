// Antigravity's subagent tools: invoke_subagent starts one, manage_subagents lists or stops them.
import { firstMarkdownPlainLine } from '../../markdown/markdown-plain-line'
import { isRecord } from '../../agent-status/child-work/agent-status-child-work-value-guards'
import { extractString } from '../../text/trimmed-string'
import type { NativeChatTaskRow } from './native-chat-task-row'
import type { NativeChatToolRowVerb } from './native-chat-tool-line-label'
import { normalizeToolInput, summarizeToolInput } from './native-chat-tool-summary'

type Verbs = { running: NativeChatToolRowVerb; completed: NativeChatToolRowVerb }

const MANAGE_SUBAGENTS_VERBS: Readonly<Record<string, Verbs>> = {
  list: { running: 'checkingSubagents', completed: 'checkedSubagents' },
  kill: { running: 'stoppingSubagent', completed: 'stoppedSubagent' },
  kill_all: { running: 'stoppingSubagents', completed: 'stoppedSubagents' }
}

export const ANTIGRAVITY_SUBAGENT_ROWS: readonly (readonly [string, NativeChatTaskRow])[] = [
  [
    'invoke_subagent',
    {
      running: 'subagent',
      completed: 'subagent',
      // Its role reads like a Claude subagent's description ("Researcher comparing streaming").
      target: (input) =>
        extractString(input.Role) ??
        extractString(input.TypeName) ??
        (typeof input.Prompt === 'string' ? firstMarkdownPlainLine(input.Prompt) || null : null)
    }
  ],
  [
    'manage_subagents',
    {
      running: 'subagent',
      completed: 'subagent',
      target: () => '',
      verbs: (input) => {
        const action = extractString(input.Action)
        return action ? (MANAGE_SUBAGENTS_VERBS[action] ?? null) : null
      }
    }
  ]
]

export const ANTIGRAVITY_SUBAGENT_ROW_NAMES: ReadonlySet<string> = new Set(
  ANTIGRAVITY_SUBAGENT_ROWS.map(([name]) => name)
)

/** What a call says about itself, in its input or in the `Arguments` envelope around it. */
function readableArgument(input: object): string | null {
  const keys = Object.keys(input)
  const inner =
    keys.length === 1 && 'Arguments' in input ? normalizeToolInput(input.Arguments) : null
  const envelope = isRecord(inner) ? inner : input
  if (!isRecord(envelope)) {
    return null
  }
  for (const key of ['toolSummary', 'thought', 'current_step']) {
    const text = extractString(envelope[key])
    const summary = text && summarizeToolInput(text)
    if (summary) {
      return summary
    }
  }
  return null
}

/** Subagent and agent-management rows, and empty inputs, never show their input as JSON: with no
 *  readable field they name the tool alone. Other tools say it in their own words, else keep it,
 *  since their arguments say what ran. */
export function withoutSerializedInput(label: string, input: unknown, quiet: boolean): string {
  if (input === null || typeof input !== 'object' || label !== summarizeToolInput(input)) {
    return label
  }
  return quiet || Object.keys(input).length === 0 ? '' : (readableArgument(input) ?? label)
}
