// The visible message a card click sends: one short line for the person, then the A2UI v1.0
// renderer-to-agent `action` in a ```orca-ui-action fence for the agent to parse. Chat bubbles show
// only the line; copy and previews drop the fence.

import { ORCA_UI_ACTION_FENCE_LANGUAGE, ORCA_UI_PROTOCOL_VERSION } from './orca-ui-fence'
import { isOrcaUiObject } from './orca-ui-data-model'
import { resolveOrcaUiString, resolveOrcaUiValue, type OrcaUiScope } from './orca-ui-resolve'

export type OrcaUiAction = {
  name: string
  surfaceId: string
  sourceComponentId: string
  timestamp: string
  context: Record<string, unknown>
  userMessage?: string
}

const LINE_MAX = 200

/** The message to send for a click: `↳ Chose Postgres`, then the action envelope. */
export function orcaUiActionMessage(action: OrcaUiAction, label: string): string {
  const shown = (action.userMessage ?? label).replace(/\s+/g, ' ').trim() || action.name
  const line = `↳ ${shown.length > LINE_MAX ? `${shown.slice(0, LINE_MAX - 1)}…` : shown}`
  const envelope = { version: ORCA_UI_PROTOCOL_VERSION, action }
  return `${line}\n\n\`\`\`${ORCA_UI_ACTION_FENCE_LANGUAGE}\n${JSON.stringify(envelope)}\n\`\`\``
}

const OPENER = `\`\`\`${ORCA_UI_ACTION_FENCE_LANGUAGE}\n`

/** A sent click split into the line the bubble shows and its action; null for any other message.
 *  Callers pass only the person's own messages, so nobody else's text can hide part of itself. */
export function parseOrcaUiActionMessage(
  text: string
): { line: string; action: OrcaUiAction } | null {
  const start = text.lastIndexOf(OPENER)
  if (start === -1) {
    return null
  }
  const body = text.slice(start + OPENER.length).replace(/\r/g, '')
  const end = body.indexOf('\n```')
  if (end === -1 || body.slice(end + 4).trim() !== '' || body.slice(0, end).includes('\n')) {
    return null
  }
  try {
    const envelope = JSON.parse(body.slice(0, end)) as { version?: unknown; action?: OrcaUiAction }
    const action = envelope.action
    if (
      envelope.version !== ORCA_UI_PROTOCOL_VERSION ||
      typeof action !== 'object' ||
      action === null ||
      typeof action.name !== 'string' ||
      typeof action.surfaceId !== 'string'
    ) {
      return null
    }
    return { line: text.slice(0, start).trim(), action }
  } catch {
    return null
  }
}

export type OrcaUiResolvedAction =
  | {
      kind: 'event'
      name: string
      context: Record<string, unknown>
      userMessage: string | null
    }
  | { kind: 'open-url'; url: string }
  | { kind: 'none' }

/** What a click does, with its context resolved at click time. Only http(s) links may open. */
export function resolveOrcaUiAction(action: unknown, scope: OrcaUiScope): OrcaUiResolvedAction {
  if (!isOrcaUiObject(action)) {
    return { kind: 'none' }
  }
  if (isOrcaUiObject(action.event) && typeof action.event.name === 'string') {
    const context: Record<string, unknown> = {}
    if (isOrcaUiObject(action.event.context)) {
      for (const [key, value] of Object.entries(action.event.context)) {
        context[key] = resolveOrcaUiValue(value, scope) ?? null
      }
    }
    const message = action.event.userMessage
    const userMessage = message === undefined ? '' : resolveOrcaUiString(message, scope).trim()
    return {
      kind: 'event',
      name: action.event.name,
      context,
      userMessage: userMessage.length > 0 ? userMessage : null
    }
  }
  const call = action.functionCall
  if (isOrcaUiObject(call) && call['@call'] === 'openUrl' && isOrcaUiObject(call.args)) {
    const url = resolveOrcaUiString(call.args.url, scope)
    return /^https?:\/\//i.test(url) ? { kind: 'open-url', url } : { kind: 'none' }
  }
  return { kind: 'none' }
}
