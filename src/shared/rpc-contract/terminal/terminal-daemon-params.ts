import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const TerminalDaemonRestartSeveredParams = lazyZodSchema(() =>
  z.object({
    pid: z.number().int().positive(),
    linuxStartTicks: z.string().min(1).max(32),
    bootId: z.string().min(1).max(64)
  })
)

export const SettlePausedProcessesParams = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1).max(64),
    action: z.enum(['resume', 'kill'])
  })
)

export const AutomaticWorkResumeParams = lazyZodSchema(() =>
  z.object({
    daemonNonce: z.string().min(1).max(128).optional(),
    legacyDaemonNonces: z.array(z.string().min(1).max(128)).max(128).optional()
  })
)
