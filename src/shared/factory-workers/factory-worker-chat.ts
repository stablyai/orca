/** Chat with factory workers (herdr agents). Shared by main, the plugin host and the renderer. */

export const FACTORY_WORKER_CHAT_CAPABILITY = 'factory-workers:chat'
export const FACTORY_WORKER_ROLES = ['worker', 'tester', 'coordinator', 'retro'] as const
export const FACTORY_WORKER_MESSAGE_MAX_LENGTH = 4000

export const FACTORY_WORKER_CHAT_CHANNELS = {
  list: 'factoryWorkerChat:list',
  send: 'factoryWorkerChat:send',
  opened: 'factoryWorkerChat:opened'
} as const

/** A terminal the host attached to a factory worker. Held in memory only, so never resumed. */
export type FactoryWorkerPane = {
  ptyId: string
  name: string
  agent: 'claude' | 'codex'
  sessionId: string
}

export type FactoryWorkerSendResult = { ok: true } | { ok: false; reason: string }

const WORKER_NAME = new RegExp(`^(?:${FACTORY_WORKER_ROLES.join('|')})(?:-[A-Za-z0-9]+)*$`)

export function isFactoryWorkerName(name: string): boolean {
  return name.length <= 120 && WORKER_NAME.test(name)
}

const LINE_BREAKS = /[\t\n\v\f\r\u0085\u2028\u2029]+/g
// C0/C1 (ESC among them, so no bracketed paste or key sequences) and bidi overrides.
// oxlint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

export function prepareFactoryWorkerMessage(
  raw: string
): { ok: true; text: string } | { ok: false; reason: string } {
  const text = raw.replace(LINE_BREAKS, ' ').replace(CONTROLS, '').trim()
  if (!text) {
    return { ok: false, reason: 'The message is empty.' }
  }
  if (text.length > FACTORY_WORKER_MESSAGE_MAX_LENGTH) {
    return { ok: false, reason: 'The message is too long.' }
  }
  // Why: agent TUIs read these as shell, memory or command modes; `-` would look like a CLI flag.
  if (/^[!#/-]/.test(text)) {
    return {
      ok: false,
      reason: 'A message cannot start with !, #, / or -. Use the Raw Terminal for commands.'
    }
  }
  return { ok: true, text }
}
