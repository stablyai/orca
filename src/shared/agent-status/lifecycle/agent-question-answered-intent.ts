import type { AgentType } from '../contracts/agent-status-types'
import { askOptionsHavePreview } from '../../native-chat/input/native-chat-ask'

/** Main revalidates the renderer's submit snapshot against cached status so racing real hooks outrank inference. */
export type AgentQuestionAnsweredInferenceRequest = {
  paneKey: string
  baselineUpdatedAt: number
  baselineStateStartedAt: number
  baselinePrompt: string
  baselineAgentType: AgentType | undefined
  /** Codex's skip key, not an answer: Codex reports neither, but only a skip drops a question. */
  codexSkip?: true
  /** A Yes on Claude's permission dialog; main accepts it only while that dialog is the sole one open. */
  claudePermissionApproval?: true
}

/** True for the ask-the-user-a-question tool across agents: Claude's
 *  `AskUserQuestion`, grok/Pi's `ask_user_question`, and Codex ≥0.145's
 *  `request_user_input` (same questions/options input shape).
 *  Why: this is the structured "pick an option" prompt whose full input the
 *  clients render as a live card. */
export function isAskUserQuestionTool(toolName: string | undefined): boolean {
  if (!toolName || toolName.length < 'askuserquestion'.length) {
    return false
  }
  const normalized = toolName.replaceAll(/[^a-z0-9]/gi, '').toLowerCase()
  return normalized === 'askuserquestion' || normalized === 'requestuserinput'
}

export const QUESTION_ANSWER_ENTER_INPUTS: ReadonlySet<string> = new Set([
  '\r',
  '\n',
  '\r\n',
  '\x1b[13u',
  '\x1b[13;1u'
])
const QUESTION_ANSWER_DIGIT_INPUTS: ReadonlySet<string> = new Set('123456789')

export function isPotentialQuestionAnsweredSubmitInput(data: string): boolean {
  return QUESTION_ANSWER_ENTER_INPUTS.has(data) || QUESTION_ANSWER_DIGIT_INPUTS.has(data)
}

/** True for a keystroke that approves Claude's permission dialog, whose first option is Yes and
 *  starts highlighted. Callers must also see no other input since the dialog opened: arrows, j/k,
 *  user rebinds or Esc may have moved to or picked No, and a No ends the turn with no hook, so
 *  inferring work from it would stick. 2 is left out because it is No on two-option dialogs.
 *  Claude sends no hook between the approval and the tool finishing, which can take minutes. */
export function isClaudePermissionApprovalInput(data: string): boolean {
  return data === '1' || QUESTION_ANSWER_ENTER_INPUTS.has(data)
}

// Terminal-generated replies (focus, cursor position, device attributes, OSC/DCS answers) are not keys.
const PASSIVE_TERMINAL_REPORT_RE =
  // oxlint-disable-next-line no-control-regex -- terminal reports start with ESC and end with BEL or ST.
  /^(?:\x1b\[[IO]|\x1b\[\d+;\d+R|\x1b\[\??[\d;]*c|\x1b\][\s\S]*(?:\x07|\x1b\\)|\x1bP[\s\S]*\x1b\\)$/

export function isPassiveTerminalReport(data: string): boolean {
  return data.charCodeAt(0) === 0x1b && PASSIVE_TERMINAL_REPORT_RE.test(data)
}

function readSingleSelectOptionCount(interactivePrompt: string | undefined): number | null {
  if (!interactivePrompt) {
    return null
  }
  try {
    const parsed = JSON.parse(interactivePrompt) as { questions?: unknown }
    if (!Array.isArray(parsed.questions) || parsed.questions.length !== 1) {
      return -1
    }
    const [question] = parsed.questions as { multiSelect?: unknown; options?: unknown }[]
    if (!question || question.multiSelect === true || !Array.isArray(question.options)) {
      return -1
    }
    // Why: Claude's preview selector only moves focus on a digit; Enter commits.
    return askOptionsHavePreview(question.options) ? 0 : question.options.length
  } catch {
    // Why: malformed JSON can be a length-capped multi-question payload. It is
    // not equivalent to an older hook omitting tool input, so fail closed.
    return -1
  }
}

/** True only when one keystroke is enough to finish the whole prompt.
 *  Why: digits merely advance multi-question prompts and toggle multi-selects;
 *  the synthetic "Type something" row also opens an editor instead of
 *  submitting. Without the prompt-shape gate those partial choices clear the
 *  waiting indicator while Claude is still blocked on more input. */
export function isQuestionAnsweredSubmitInput(
  data: string,
  interactivePrompt: string | undefined
): boolean {
  if (!isPotentialQuestionAnsweredSubmitInput(data)) {
    return false
  }
  const optionCount = readSingleSelectOptionCount(interactivePrompt)
  if (optionCount === -1) {
    return false
  }
  if (QUESTION_ANSWER_ENTER_INPUTS.has(data)) {
    // Older hook payloads can omit tool input; Enter remains the conservative
    // fallback because it is the ordinary submit path for a question.
    return true
  }
  if (optionCount === null) {
    return false
  }
  // Claude adds a final "Type something" row after the declared options.
  // Only declared option numbers complete a single-select immediately.
  return Number(data) <= optionCount
}
