/** A host without a local UI (or targeting a specific client) asks one connected desktop or mobile client to focus a terminal. */
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Clients (desktop and mobile) that can honor `terminalFocusRequested` over `runtime.clientEvents.subscribe`. */
export const TERMINAL_CLIENT_FOCUS_CLIENT_CAPABILITY = 'terminal.clientFocus.v1' as const

/** Hosts whose `terminal.focus` and `terminal.reveal` support `--on-client <client>`. */
export const TERMINAL_CLIENT_FOCUS_RUNTIME_CAPABILITY = 'terminal.focus.onClient.v1' as const

export type TerminalClientFocusTarget = {
  handle: string
  worktreeId: string
  tabId: string
  leafId: string | null
  /** Target host identity when switching to a terminal on another paired server (`--environment <server> --on-client <client>`). */
  targetRuntimeId?: string | null
  environmentName?: string | null
  environmentId?: string | null
}

export type TerminalClientFocusRequestEvent = {
  type: 'terminalFocusRequested'
  requestId: string
  target: TerminalClientFocusTarget
}

const Identity = lazyZodSchema(() => z.string().min(1).max(256))

export const TerminalClientFocusResultParams = lazyZodSchema(() =>
  z.object({
    requestId: Identity,
    navigated: z.boolean()
  })
)

export type TerminalClientFocusResultParams = z.infer<typeof TerminalClientFocusResultParams>

export type RuntimeTerminalFocus = {
  handle: string
  tabId: string
  worktreeId: string
  navigated?: boolean
  client?: string
}
