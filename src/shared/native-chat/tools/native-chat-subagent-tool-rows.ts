// Antigravity's subagent tools: invoke_subagent starts one, manage_subagents lists or stops them.
import { firstMarkdownPlainLine } from '../../markdown/markdown-plain-line'
import { extractString } from '../../text/trimmed-string'
import type { NativeChatTaskRow, NativeChatToolRowVerb } from './native-chat-tool-line-label'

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
