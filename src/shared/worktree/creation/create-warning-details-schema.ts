import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  CREATE_WARNING_DISTRO,
  CREATE_WARNING_MAX_ITEMS,
  CREATE_WARNING_MAX_TEXT_CODE_POINTS,
  CREATE_WARNING_MAX_UTF8_BYTES,
  NO_CREATE_WARNING,
  codePointLength,
  receivedJsonSnapshot,
  type CreateWarning,
  type CreateWarningItem,
  type CreateWarningTerminalCause
} from './create-warning-details'

const AGENT = /^[a-z0-9][a-z0-9-]{0,63}$/

const knownCause = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('wsl_distro_hold'),
      distro: z.string().regex(CREATE_WARNING_DISTRO),
      state: z.enum(['stopped', 'unverifiable'])
    }),
    z.object({
      kind: z.literal('terminal_host_cap'),
      inUse: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
      limit: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional()
    }),
    z.object({ kind: z.literal('git_bash_console_capacity') }),
    z.object({ kind: z.literal('pty_allocation_limit') }),
    z.object({ kind: z.literal('terminal_process_limit') }),
    z.object({ kind: z.literal('unknown') })
  ])
)

function boundedText(min: number) {
  return z
    .string()
    .min(min)
    .refine((text) => codePointLength(text) <= CREATE_WARNING_MAX_TEXT_CODE_POINTS)
}

// The outer item parses on its own; cause and agent are read apart so a bad cause degrades, not drops.
const terminalItemShell = lazyZodSchema(() =>
  z.looseObject({
    kind: z.literal('terminal_start_failed'),
    terminal: z.enum(['startup', 'setup', 'initial']),
    detail: boundedText(0),
    cause: z.unknown(),
    agent: z.unknown().optional(),
    unconfirmed: z.unknown().optional()
  })
)

const noteItem = lazyZodSchema(() =>
  z.looseObject({
    kind: z.literal('note'),
    text: boundedText(1)
  })
)

const detailsShell = lazyZodSchema(() =>
  z.looseObject({
    boundWarning: z.string(),
    items: z.array(z.unknown()).min(1).max(CREATE_WARNING_MAX_ITEMS)
  })
)

function readItem(value: unknown): CreateWarningItem | null {
  const note = noteItem.safeParse(value)
  if (note.success) {
    return { kind: 'note', text: note.data.text }
  }
  const shell = terminalItemShell.safeParse(value)
  if (!shell.success) {
    return null
  }
  const cause = knownCause.safeParse(shell.data.cause)
  const { agent, unconfirmed } = shell.data
  return {
    kind: 'terminal_start_failed',
    terminal: shell.data.terminal,
    cause: cause.success ? (cause.data satisfies CreateWarningTerminalCause) : { kind: 'unknown' },
    detail: shell.data.detail,
    ...(typeof agent === 'string' && AGENT.test(agent) ? { agent } : {}),
    ...(unconfirmed === true ? { unconfirmed: true as const } : {})
  }
}

/** The received `warning`, read once; undefined when absent, empty, or unreadable. Never throws. */
function receivedWarning(result: unknown): string | undefined {
  if (typeof result !== 'object' || result === null) {
    return undefined
  }
  try {
    const warning = 'warning' in result ? result.warning : undefined
    return typeof warning === 'string' && warning !== '' ? warning : undefined
  } catch {
    return undefined
  }
}

/** A create result as received, whose add-on is not yet read. */
type ReceivedWarningDetails = { readonly warningDetails?: unknown }

/** The items of `result`'s add-on when it is bound to `warning`, already read. Never throws. */
function boundItems(result: ReceivedWarningDetails, warning: string): CreateWarningItem[] | null {
  let snapshot: { json: unknown } | null = null
  try {
    // The whole received add-on, unknown fields included, before any is dropped: an oversized one
    // must not pass as a short valid note that a later hop re-sends.
    snapshot =
      'warningDetails' in result
        ? receivedJsonSnapshot(result.warningDetails, CREATE_WARNING_MAX_UTF8_BYTES)
        : null
  } catch {
    return null
  }
  if (!snapshot) {
    return null
  }
  const details = detailsShell.safeParse(snapshot.json)
  if (!details.success || details.data.boundWarning !== warning) {
    return null
  }
  const items: CreateWarningItem[] = []
  for (const value of details.data.items) {
    const item = readItem(value)
    if (!item) {
      return null
    }
    items.push(item)
  }
  return items
}

/** Typed parts bound to exactly this `warning`, or null for the legacy path. Never throws. */
export function readCreateWarningItems(result: unknown): CreateWarningItem[] | null {
  const warning = receivedWarning(result)
  return warning === undefined || typeof result !== 'object' || result === null
    ? null
    : boundItems(result, warning)
}

/** Lifts a received pair: its items when bound and valid, else incomplete so no details travel on. */
export function createWarningOf(result: {
  warning?: string
  warningDetails?: unknown
}): CreateWarning {
  // One read of `warning`, so the items and the text they are bound to cannot drift apart.
  const warning = receivedWarning(result)
  if (warning === undefined) {
    return NO_CREATE_WARNING
  }
  const items = boundItems(result, warning)
  return items ? { warning, items, complete: true } : { warning, items: [], complete: false }
}
