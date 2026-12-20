import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  TERMINAL_VIEWPORT_MAX_COLS,
  TERMINAL_VIEWPORT_MAX_ROWS,
  TERMINAL_VIEWPORT_MIN_COLS,
  TERMINAL_VIEWPORT_MIN_ROWS
} from '../../terminal/viewport/terminal-viewport'
import { requiredString } from '../rpc-param-primitives'

export const TerminalHandle = lazyZodSchema(() =>
  z.object({ terminal: requiredString('Missing terminal handle') })
)

export const TerminalSetDisplayMode = lazyZodSchema(() =>
  TerminalHandle.extend({
    // Why: 'auto' = mobile drives dims while subscribed (desktop restores on last-leave); 'desktop' = no resize, mobile scales to fit.
    mode: z.enum(['auto', 'desktop']),
    // Why: identifies the caller for the driver state machine; optional for older mobile clients.
    client: z
      .object({
        id: requiredString('Missing client ID'),
        type: z.enum(['mobile', 'desktop']).default('desktop').optional()
      })
      .optional(),
    // Why: carries the measured viewport so an 'auto' toggle on a viewport-less record can phone-fit instead of no-op'ing.
    viewport: z
      .object({
        cols: z.number().int().positive(),
        rows: z.number().int().positive()
      })
      .optional()
  })
)

export const TerminalUnsubscribe = lazyZodSchema(() =>
  z.object({
    subscriptionId: requiredString('Missing subscription ID'),
    // Rebuild terminal:clientId cleanup keys for older bare subscription IDs (docs/mobile-presence-lock.md).
    client: z
      .object({
        id: requiredString('Missing client ID')
      })
      .optional(),
    // Address the exact subscribe frame so stale unsubscribe cannot end a replacement stream.
    requestId: z.string().min(1).optional()
  })
)

// Update in place: resubscribe flashed lock banners and stranded phone dimensions (docs/mobile-presence-lock.md).
export const TerminalUpdateViewport = lazyZodSchema(() =>
  TerminalHandle.extend({
    client: z.object({
      id: requiredString('Missing client ID'),
      type: z.enum(['mobile', 'desktop']).default('mobile').optional()
    }),
    viewport: z.object({
      cols: z.number().int().min(TERMINAL_VIEWPORT_MIN_COLS).max(TERMINAL_VIEWPORT_MAX_COLS),
      rows: z.number().int().min(TERMINAL_VIEWPORT_MIN_ROWS).max(TERMINAL_VIEWPORT_MAX_ROWS)
    }),
    claim: z.boolean().optional()
  })
)

// Why: phone-fit auto-restore preference (docs/mobile-fit-hold.md); `null` = Indefinite, finite ms clamped to [5_000, 60min] server-side.
export const TerminalSetAutoRestoreFit = lazyZodSchema(() =>
  z.object({
    ms: z.number().nullable()
  })
)

export const TerminalRestartAgent = lazyZodSchema(() =>
  TerminalHandle.extend({
    mode: z.enum(['resume', 'fresh']),
    agent: requiredString('Missing agent'),
    sessionId: z.string().min(1).max(512).nullable(),
    transcriptPath: z.string().min(1).max(4096).nullable()
  })
)

export const TerminalChatAgentState = lazyZodSchema(() =>
  z
    .object({
      paneKey: z.string().min(1).max(512).optional(),
      terminal: z.string().min(1).max(512).optional(),
      // The user's Stop retrying: no further automatic resume until the agent runs again.
      cancelRestart: z.literal(true).optional(),
      // Restart with history after the session file is gone: also return Orca's saved history of the chat.
      history: z.literal(true).optional(),
      // The conversation the person acted on: when the chat's record names another, nothing is cancelled or read.
      // Older hosts drop it and act as before.
      sessionId: z.string().min(1).max(512).optional()
    })
    .refine((params) => params.paneKey !== undefined || params.terminal !== undefined, {
      message: 'Missing pane key or terminal'
    })
)
