import { z } from 'zod'

export const ManagedDataAccountProviderParams = z.object({
  provider: z.enum(['opencode', 'devin'])
})
export const AddDataAccountParams = ManagedDataAccountProviderParams.extend({
  sourceDataHome: z.string().min(1),
  label: z.string().trim().min(1).max(120)
})
export const SelectDataAccountParams = ManagedDataAccountProviderParams.extend({
  accountId: z.uuid().nullable()
})
export const RemoveDataAccountParams = ManagedDataAccountProviderParams.extend({
  accountId: z.uuid()
})

export const CodexResetTarget = z.discriminatedUnion('runtime', [
  z.object({ runtime: z.literal('host'), wslDistro: z.null() }).strict(),
  // Why: reset scope must identify one exact WSL distro; null means all slots only for selection.
  z.object({ runtime: z.literal('wsl'), wslDistro: z.string().trim().min(1).max(255) }).strict()
])

export const CodexSelectionTarget = z.discriminatedUnion('runtime', [
  z.object({ runtime: z.literal('host'), wslDistro: z.null() }).strict(),
  z
    .object({
      runtime: z.literal('wsl'),
      // A null distro intentionally means all WSL selection slots.
      wslDistro: z.string().trim().min(1).max(255).nullable()
    })
    .strict()
])

export const SelectAccountParams = z.object({
  accountId: z
    .union([z.string().min(1, 'Missing accountId'), z.null()])
    .transform((v) => (v === null ? null : v))
})

export const SelectClaudeAccountParams = SelectAccountParams.extend({
  // The web client moves running sessions in its own window; older hosts strip this.
  movesRunningSessions: z.literal(true).optional(),
  // The switching client's own choice for the host's running terminals; older hosts strip this.
  runningSessions: z.enum(['ask', 'restart', 'keep']).optional(),
  // Answers the Ask an earlier switch to this account left open; never switches accounts itself.
  answersAsk: z.literal(true).optional()
})

export const SelectCodexAccountForTargetParams = SelectAccountParams.extend({
  target: CodexSelectionTarget
})

export const RemoveAccountParams = z.object({
  accountId: z.string().min(1, 'Missing accountId')
})

// Blank clears the name; the service enforces the length limit with a readable error.
export const RenameAccountParams = z.object({
  accountId: z.string().min(1, 'Missing accountId'),
  displayName: z.string().nullable()
})

export const CodexResetExpectedScope = z
  .object({
    target: CodexResetTarget,
    accountId: z.string().min(1, 'Missing accountId').max(512),
    accountRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    offerRevision: z.string().startsWith('v1:', 'Invalid offerRevision').max(4_096)
  })
  .strict()

export const ConsumeCodexResetCreditParams = z
  .object({
    // Retries share a host-ledger attempt so the same offer/account never spends a credit twice.
    idempotencyKey: z.uuid('Invalid idempotencyKey'),
    expectedScope: CodexResetExpectedScope
  })
  .strict()

export const AddClaudeFromConfigDirParams = z.object({
  configDir: z.string().min(1, 'Missing configDir'),
  runtime: z.enum(['host', 'wsl']).optional(),
  wslDistro: z.string().nullish(),
  previousLegacyCredentialsSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/, 'Invalid legacy credential digest')
    .nullable()
    .optional()
})

export const AddCodexFromHomeParams = z.object({
  sourceHome: z.string().min(1, 'Missing sourceHome'),
  runtime: z.enum(['host', 'wsl']).optional(),
  wslDistro: z.string().nullish()
})

// Account list opts out: forced usage refresh bypasses throttle/Retry-After and costs a serial round trip per account.
export const ListAccountsParams = z.object({
  refreshUsage: z.boolean().default(true),
  // Older hosts strip this and skip the refresh, which matches their prior behavior.
  refreshStaleUsage: z.boolean().optional()
})

export const AccountsUnsubscribeParams = z.object({
  subscriptionId: z
    .unknown()
    .transform((value) => (typeof value === 'string' && value.length > 0 ? value : ''))
    .pipe(z.string().min(1, 'Missing subscriptionId'))
})

const ClaudeSignInTarget = {
  runtime: z.enum(['host', 'wsl']).optional(),
  wslDistro: z.string().nullish()
}

export const BeginClaudeSignInParams = z
  .object({ accountId: z.string().min(1).optional(), ...ClaudeSignInTarget })
  .strict()

export const FinishClaudeSignInParams = z
  .object({ accountId: z.string().min(1), ...ClaudeSignInTarget })
  .strict()

export const HostAccountSignInStartParams = z.object({
  provider: z.enum(['claude', 'codex']),
  // Clients send it only to hosts advertising accounts.host-sign-in-callback.v1.
  callback: z.boolean().optional(),
  /** Re-authenticates this saved account instead of adding one; send only to hosts with the reauth capability. */
  accountId: z.string().min(1).max(128).optional()
})

export const HostAgentSignInStatusParams = z.object({ force: z.boolean().optional() })

export const HostAgentSignOutParams = z.object({ agent: z.enum(['claude', 'codex']) })

export const AuthCallbackTunnelParams = z.object({ flowId: z.string().min(1).max(64) })

/** A loopback port an agent on the host listens on for an OAuth redirect (never privileged ports). */
export const LoopbackCallbackTunnelParams = z.object({
  port: z.number().int().min(1024).max(65_535)
})

export const HostAccountSignInWaitParams = z.object({
  flowId: z.string().min(1).max(64),
  afterRevision: z.number().int().nonnegative().default(0)
})

export const HostAccountSignInFlowParams = z.object({ flowId: z.string().min(1).max(64) })

export const HostAccountSignInCodeParams = HostAccountSignInFlowParams.extend({
  code: z
    .string()
    .trim()
    .min(1, 'Paste the code from the sign-in page.')
    .max(4_096)
    // Why: the code becomes one line on the login's stdin; a newline inside it would answer twice.
    .regex(/^[^\s\p{Cc}]+$/u, 'That code has spaces or line breaks in it. Copy it again.')
})
