import { nativeChatApprovalAcceptKey } from '../../native-chat-agent-support'
import { sliceAtCodeUnitLimit } from '../../../text/surrogate-safe-text-slice'

/** The facts in a status row's `{ approval: { tool, summary } }` envelope; callers own labels. */
export type NativeChatApprovalEnvelope = {
  tool: string
  summary?: string
  /** Keys that answer the agent's default TUI approval prompt. */
  allowSend: string
  denySend: string
}

const ESCAPE = String.fromCharCode(27)
const MENU_KEYS_RE = new RegExp(`^(?:${ESCAPE}\\[[AB])*\r$`)

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readEnvelopeField(
  interactivePrompt: string | undefined | null,
  key: string
): Record<string, unknown> | null {
  if (!interactivePrompt) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(interactivePrompt)
  } catch {
    return null
  }
  if (!isPlainRecord(parsed)) {
    return null
  }
  const field: unknown = Object.entries(parsed).find(([name]) => name === key)?.[1]
  return isPlainRecord(field) ? field : null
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
  const tool = typeof approval.tool === 'string' ? approval.tool.trim() : ''
  if (tool.length === 0) {
    return null
  }
  const summary = typeof approval.summary === 'string' ? approval.summary.trim() : ''
  return {
    tool,
    ...(summary.length > 0 ? { summary } : {}),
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
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max
}

/** A startup menu read off the screen; no choices means only the terminal can answer it. */
export function buildNativeChatStartupMenuPrompt(menu: {
  description?: string
  choices: NativeChatStartupMenuChoice[]
}): string {
  const description =
    menu.description !== undefined
      ? sliceAtCodeUnitLimit(menu.description, STARTUP_MENU_DESCRIPTION_MAX)
      : undefined
  return JSON.stringify({
    startupMenu: {
      choices: menu.choices,
      ...(description && description.trim().length > 0 ? { description } : {})
    }
  })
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
    if (!isPlainRecord(choice)) {
      return null
    }
    const label: unknown = choice.label
    const send: unknown = choice.send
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
