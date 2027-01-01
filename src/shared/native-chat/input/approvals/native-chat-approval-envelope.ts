import { nativeChatApprovalAcceptKey } from '../../native-chat-agent-support'

/** The facts in a status row's `{ approval: { tool, summary, planTitle, noAlways } }` envelope; callers own labels. */
type NativeChatApprovalEnvelope = {
  tool: string
  summary?: string
  /** The heading of the plan to approve; absent without one and from older hosts. */
  planTitle?: string
  /** Option 2 of the prompt is not "don't ask again"; absent from hosts that predate the marker. */
  noAlways?: true
  /** Keys that answer the agent's default TUI approval prompt. */
  allowSend: string
  denySend: string
}

const ESCAPE = String.fromCharCode(27)
const MENU_KEYS_RE = new RegExp(`^(?:${ESCAPE}\\[[AB])*\r$`)

function readEnvelopeField(
  interactivePrompt: string | undefined | null,
  key: string
): object | null {
  if (!interactivePrompt) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(interactivePrompt)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return null
  }
  const field: unknown = Object.entries(parsed).find(([name]) => name === key)?.[1]
  return typeof field === 'object' && field !== null ? field : null
}

/** Read the approval envelope published in agentStatus.interactivePrompt on PermissionRequest. */
export function parseNativeChatApprovalEnvelope(
  interactivePrompt: string | undefined | null,
  agent?: string
): NativeChatApprovalEnvelope | null {
  const approval = readEnvelopeField(interactivePrompt, 'approval')
  if (!approval || !('tool' in approval)) {
    return null
  }
  const tool = approval.tool
  if (typeof tool !== 'string' || tool.length === 0) {
    return null
  }
  const summary = 'summary' in approval ? approval.summary : undefined
  const planTitle = 'planTitle' in approval ? approval.planTitle : undefined
  return {
    tool,
    ...(typeof summary === 'string' && summary.length > 0 ? { summary } : {}),
    ...(typeof planTitle === 'string' && planTitle.length > 0 ? { planTitle } : {}),
    ...('noAlways' in approval && approval.noAlways === true ? { noAlways: true } : {}),
    allowSend: nativeChatApprovalAcceptKey(agent),
    denySend: ESCAPE
  }
}

/** A folder-trust dialog read off the screen; a null `trustSend` (unaimable trust choice) leaves only Esc,
 * and `escBack` marks an Esc that goes back without quitting the agent (Codex's `esc back`). */
export function buildNativeChatFolderTrustPrompt(
  trustSend: string | null,
  escBack: boolean
): string {
  return JSON.stringify({
    folderTrust: { ...(trustSend ? { trustSend } : {}), ...(escBack ? { escBack } : {}) }
  })
}

export function parseNativeChatFolderTrustEnvelope(
  interactivePrompt: string | undefined | null
): { trustSend: string | null; exitSend: string; escBack: boolean } | null {
  const trust = readEnvelopeField(interactivePrompt, 'folderTrust')
  if (!trust) {
    return null
  }
  const escBack = 'escBack' in trust && trust.escBack === true
  if (!('trustSend' in trust)) {
    return { trustSend: null, exitSend: ESCAPE, escBack }
  }
  const trustSend = trust.trustSend
  // Only arrow keys then Return; anything else is not a trust-choice keystroke.
  if (typeof trustSend !== 'string' || !MENU_KEYS_RE.test(trustSend)) {
    return null
  }
  return { trustSend, exitSend: ESCAPE, escBack }
}

export type NativeChatStartupMenuChoice = { label: string; send: string }

const STARTUP_MENU_LABEL_MAX = 300
// Room for a full screen of warning text, which the user reads before answering.
export const STARTUP_MENU_DESCRIPTION_MAX = 4000
const STARTUP_MENU_CHOICES_MAX = 9

function isStartupMenuText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max
}

/** A startup menu read off the screen; no choices means only the terminal can answer it. */
export function buildNativeChatStartupMenuPrompt(menu: {
  description?: string
  choices: NativeChatStartupMenuChoice[]
}): string {
  const description = menu.description?.slice(0, STARTUP_MENU_DESCRIPTION_MAX)
  return JSON.stringify({ startupMenu: { ...menu, ...(description ? { description } : {}) } })
}

export function parseNativeChatStartupMenuEnvelope(
  interactivePrompt: string | undefined | null
): { description?: string; choices: NativeChatStartupMenuChoice[] } | null {
  const menu = readEnvelopeField(interactivePrompt, 'startupMenu')
  if (!menu || !('choices' in menu) || !Array.isArray(menu.choices)) {
    return null
  }
  const choices: NativeChatStartupMenuChoice[] = []
  for (const choice of menu.choices.slice(0, STARTUP_MENU_CHOICES_MAX)) {
    const label: unknown = choice?.label
    const send: unknown = choice?.send
    // Arrow keys then Return, or Escape (a footer action such as reject all); nothing else is a menu keystroke.
    if (
      !isStartupMenuText(label, STARTUP_MENU_LABEL_MAX) ||
      typeof send !== 'string' ||
      (send !== ESCAPE && !MENU_KEYS_RE.test(send))
    ) {
      return null
    }
    choices.push({ label, send })
  }
  const description = 'description' in menu ? menu.description : undefined
  return {
    ...(isStartupMenuText(description, STARTUP_MENU_DESCRIPTION_MAX) ? { description } : {}),
    choices
  }
}
