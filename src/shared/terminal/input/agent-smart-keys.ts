import type { AgentStatusEntry } from '../../agent-status/contracts/agent-status-types'
import { hookRowAgentPhase } from '../../agent-status/lifecycle/agent-transitions'
import { parseNativeChatApprovalEnvelope } from '../../native-chat/input/approvals/native-chat-approval-envelope'
import { parseAskFromStatus } from '../../native-chat/input/native-chat-ask'
import { resolveNativeChatTranscriptAgent } from '../../native-chat/native-chat-agent-support'

const ESC = '\x1b'
const ARROW_UP = '\x1b[A'
const ARROW_LEFT = '\x1b[D'
const ARROW_RIGHT = '\x1b[C'
const SHIFT_TAB = '\x1b[Z'
const SHIFT_LEFT = '\x1b[1;2D'

/** The gap between a key's writes; ESC ESC in one write reads as Alt+Esc, not two presses. */
export const AGENT_SMART_KEY_STEP_MS = 120

export type AgentSmartKeyAgent = 'claude' | 'codex' | 'opencode'

export type AgentSmartKeyState = 'working' | 'permission' | 'question' | 'idle'

export type AgentSmartKeyName =
  | 'stop'
  | 'sendNow'
  | 'background'
  | 'mode'
  | 'yes'
  | 'always'
  | 'no'
  | 'cancel'
  | 'history'
  | 'rewind'
  | 'queue'
  | 'edit'
  | 'answer'
  | 'skip'
  | 'confirm'
  | 'reject'

export type AgentSmartKey = {
  readonly id: string
  /** The word on the key; null when the combo itself is the label (digits, arrows). */
  readonly name: AgentSmartKeyName | null
  /** The real keys it presses. */
  readonly combo: string
  /** One terminal write each, AGENT_SMART_KEY_STEP_MS apart. */
  readonly writes: readonly string[]
  /** The prompt's accept key. */
  readonly primary?: true
}

export type AgentSmartKeySet = {
  /** The tab's own agent, e.g. openclaude, for its icon. */
  readonly agentId: string
  readonly state: AgentSmartKeyState
  readonly keys: readonly AgentSmartKey[]
}

type AgentSmartKeyRow = Pick<
  AgentStatusEntry,
  'state' | 'interrupted' | 'mainAgent' | 'interactivePrompt' | 'toolName'
>

const word = (
  name: AgentSmartKeyName,
  combo: string,
  writes: readonly string[],
  primary?: true
): AgentSmartKey => ({ id: name, name, combo, writes, ...(primary ? { primary } : {}) })

const plain = (id: string, combo: string, write: string): AgentSmartKey => ({
  id,
  name: null,
  combo,
  writes: [write]
})

// Never a key that quits the agent, such as Ctrl+C on an empty Codex or OpenCode prompt.
const STATE_KEYS: Record<
  AgentSmartKeyAgent,
  Partial<Record<Exclude<AgentSmartKeyState, 'question'>, readonly AgentSmartKey[]>>
> = {
  claude: {
    working: [
      word('stop', 'Esc', [ESC]),
      word('sendNow', '⌃X ⌃S', ['\x18\x13']),
      word('background', '⌃B', ['\x02']),
      word('mode', '⇧Tab', [SHIFT_TAB])
    ],
    permission: [
      word('yes', '1', ['1'], true),
      word('always', '2', ['2']),
      word('no', 'Esc', [ESC])
    ],
    idle: [
      word('mode', '⇧Tab', [SHIFT_TAB]),
      word('history', '↑', [ARROW_UP]),
      word('rewind', 'Esc Esc', [ESC, ESC])
    ]
  },
  codex: {
    working: [
      word('stop', 'Esc', [ESC]),
      word('queue', 'Tab', ['\t']),
      // Pulls the last queued message back into the composer.
      word('edit', '⇧←', [SHIFT_LEFT])
    ],
    // No Always: it is `p` for a command-prefix rule and `a` otherwise, and the hook doesn't say which.
    // `n` turns down only this request; Esc would also drop every queued approval.
    permission: [word('yes', 'y', ['y'], true), word('no', 'n', ['n'])]
  },
  opencode: {
    // OpenCode asks for a second Esc before it interrupts.
    working: [word('stop', 'Esc Esc', [ESC, ESC])],
    permission: [
      plain('left', '←', ARROW_LEFT),
      plain('right', '→', ARROW_RIGHT),
      word('confirm', 'Enter', ['\r'], true),
      word('reject', 'Esc', [ESC])
    ]
  }
}

/** The bytes of a working agent's Stop key when one write presses it; null when it has none or
 *  needs paced presses (OpenCode's Esc Esc). */
export function agentTurnStopWrite(agentId: string | null | undefined): string | null {
  // Antigravity has no phone smart-key row, but single Esc cancels an active turn.
  if (agentId === 'antigravity') {
    return ESC
  }
  const agent = resolveNativeChatTranscriptAgent(agentId)
  const stop =
    agent === 'claude' || agent === 'codex' || agent === 'opencode'
      ? STATE_KEYS[agent].working?.find((key) => key.name === 'stop')
      : undefined
  return stop?.writes.length === 1 ? (stop.writes[0] ?? null) : null
}

function questionKeys(
  agent: AgentSmartKeyAgent,
  row: AgentSmartKeyRow
): readonly AgentSmartKey[] | null {
  const ask = parseAskFromStatus(row.interactivePrompt, row.toolName)
  if (!ask) {
    return null
  }
  // The phone can't see which question is open, so offer digits for the longest one.
  const optionCount = Math.min(9, Math.max(0, ...ask.questions.map((q) => q.options.length)))
  const digits = Array.from({ length: optionCount }, (_, index) =>
    plain(`option${index + 1}`, String(index + 1), String(index + 1))
  )
  if (agent === 'codex') {
    // Codex keeps working while its async question waits collapsed under the composer; ⇧← opens it.
    return ask.replyAsMessage
      ? [
          word('answer', '⇧←', [SHIFT_LEFT], true),
          ...digits,
          plain('enter', 'Enter', '\r'),
          word('skip', '⌃]', ['\x1d'])
        ]
      : null
  }
  if (agent !== 'claude' || optionCount === 0) {
    return null
  }
  return [
    ...digits,
    plain('left', '←', ARROW_LEFT),
    plain('right', '→', ARROW_RIGHT),
    word('cancel', 'Esc', [ESC])
  ]
}

/** The keys for what a terminal agent is doing now, or null when its agent or state isn't known. */
export function resolveAgentSmartKeys(
  agentId: string | null | undefined,
  row: AgentSmartKeyRow | null | undefined
): AgentSmartKeySet | null {
  const transcriptAgent = resolveNativeChatTranscriptAgent(agentId)
  if (
    !agentId ||
    !row ||
    (transcriptAgent !== 'claude' && transcriptAgent !== 'codex' && transcriptAgent !== 'opencode')
  ) {
    return null
  }
  const agent: AgentSmartKeyAgent = transcriptAgent
  const withKeys = (
    state: AgentSmartKeyState,
    keys: readonly AgentSmartKey[] | null | undefined
  ): AgentSmartKeySet | null => (keys && keys.length > 0 ? { agentId, state, keys } : null)
  const phase = hookRowAgentPhase(row)
  if (phase === 'working') {
    return withKeys('working', STATE_KEYS[agent].working)
  }
  if (phase !== 'needs-you') {
    return withKeys('idle', STATE_KEYS[agent].idle)
  }
  const approval = parseNativeChatApprovalEnvelope(row.interactivePrompt, agent)
  if (approval) {
    // Claude's plan choices select a permission mode. Option 2 can mean "manually approve edits".
    if (agentId === 'claude' && approval.tool === 'ExitPlanMode' && !approval.noAlways) {
      return withKeys('permission', [
        plain('option1', '1', '1'),
        plain('option2', '2', '2'),
        word('cancel', 'Esc', [ESC])
      ])
    }
    // Why: 2 would answer No or switch Claude to auto mode when the host says there is no Always.
    return withKeys(
      'permission',
      STATE_KEYS[agent].permission?.filter((key) => key.name !== 'always' || !approval.noAlways)
    )
  }
  return withKeys('question', questionKeys(agent, row))
}

/** Whether two sets draw the same keys, so a fresh status object doesn't redraw the row. */
export function sameSmartKeySet(a: AgentSmartKeySet | null, b: AgentSmartKeySet | null): boolean {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.agentId === b.agentId &&
      a.state === b.state &&
      a.keys.length === b.keys.length &&
      a.keys.every((key, index) => key.id === b.keys[index]?.id))
  )
}
