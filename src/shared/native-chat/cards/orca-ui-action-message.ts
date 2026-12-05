// The visible message a card click sends: one short line for the person, then the A2UI v1.0
// renderer-to-agent `action` in a ```orca-ui-action fence for the agent to parse. Chat bubbles show
// only the line; copy and previews drop the fence.

import { ORCA_UI_ACTION_FENCE_LANGUAGE, ORCA_UI_PROTOCOL_VERSION } from './orca-ui-fence'
import { isOrcaUiObject } from './orca-ui-data-model'
import { resolveOrcaUiString, resolveOrcaUiValue, type OrcaUiScope } from './orca-ui-resolve'
import type { OrcaUiComponent } from './orca-ui-catalog'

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

/** The fields a sent action is read by; the rest come from the same message format Orca writes. */
function isSentAction(value: unknown): value is OrcaUiAction {
  return (
    isOrcaUiObject(value) && typeof value.name === 'string' && typeof value.surfaceId === 'string'
  )
}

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
    const envelope: unknown = JSON.parse(body.slice(0, end))
    if (
      !isOrcaUiObject(envelope) ||
      envelope.version !== ORCA_UI_PROTOCOL_VERSION ||
      !isSentAction(envelope.action)
    ) {
      return null
    }
    return { line: text.slice(0, start).trim(), action: envelope.action }
  } catch {
    return null
  }
}

/** What a click does, with its context resolved now: send the action message, or open an http(s) link. */
export function orcaUiClick(
  component: OrcaUiComponent,
  scope: OrcaUiScope,
  surfaceId: string,
  label: string
): { kind: 'send'; text: string } | { kind: 'open-url'; url: string } | null {
  const { action } = component
  if (!isOrcaUiObject(action)) {
    return null
  }
  const { event, functionCall: call } = action
  if (isOrcaUiObject(event) && typeof event.name === 'string') {
    const context: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(isOrcaUiObject(event.context) ? event.context : {})) {
      context[key] = resolveOrcaUiValue(value, scope) ?? null
    }
    const userMessage = resolveOrcaUiString(event.userMessage, scope).trim()
    const sent: OrcaUiAction = {
      name: event.name,
      surfaceId,
      sourceComponentId: component.id,
      timestamp: new Date().toISOString(),
      context,
      ...(userMessage ? { userMessage } : {})
    }
    return { kind: 'send', text: orcaUiActionMessage(sent, label) }
  }
  if (isOrcaUiObject(call) && call['@call'] === 'openUrl' && isOrcaUiObject(call.args)) {
    const url = resolveOrcaUiString(call.args.url, scope)
    return /^https?:\/\//i.test(url) ? { kind: 'open-url', url } : null
  }
  return null
}

/** Names one clicked action button: its id, plus the list item it sits in for a template's copies. */
export function orcaUiChoiceKey(component: OrcaUiComponent, scope: OrcaUiScope): string {
  return scope.base.length === 0 ? component.id : `${component.id}@/${scope.base.join('/')}`
}

/** Whether a click on the component sends an action to the agent (not an openUrl link). */
export function orcaUiSendsAction(component: OrcaUiComponent): boolean {
  const { action } = component
  return (
    isOrcaUiObject(action) && isOrcaUiObject(action.event) && typeof action.event.name === 'string'
  )
}
