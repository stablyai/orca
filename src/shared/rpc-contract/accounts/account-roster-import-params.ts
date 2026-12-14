import * as z from 'zod'
import { MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH } from '../../agent-accounts/managed-account-display-names'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const ACCOUNT_ROSTER_IMPORT_METHOD = 'accounts.importRoster'
export const ACCOUNT_ROSTER_IMPORT_CAPABILITY = 'accounts.importRoster.v1'
export const ACCOUNT_ROSTER_MAX_ROWS = 64
export const ACCOUNT_ROSTER_MAX_PAYLOAD_BYTES = 64 * 1024

export const hasControlChar = (value: string): boolean =>
  [...value].some((ch) => {
    const code = ch.charCodeAt(0)
    return code < 0x20 || code === 0x7f
  })

const safeText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !hasControlChar(v), 'Control characters are not allowed.')
const optionalSafeText = (max: number) => safeText(max).nullable().optional()
const safeEmail = safeText(254).refine((v) => v.includes('@'), 'Invalid email address.')

const ClaudeImportRowSchema = z
  .object({
    email: safeEmail,
    organizationUuid: safeText(128),
    organizationName: optionalSafeText(200),
    displayName: optionalSafeText(MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH),
    paused: z.boolean()
  })
  .strict()

const CodexImportRowSchema = z
  .object({
    email: safeEmail,
    workspaceAccountId: optionalSafeText(128),
    providerAccountId: optionalSafeText(128),
    workspaceLabel: optionalSafeText(200),
    displayName: optionalSafeText(MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH),
    paused: z.boolean()
  })
  .strict()

const withBoundedSelection = <T extends z.ZodTypeAny>(rowSchema: T) =>
  z
    .object({
      accounts: z.array(rowSchema).max(ACCOUNT_ROSTER_MAX_ROWS),
      selectedIndex: z.number().int().min(0).nullable().optional()
    })
    .strict()
    .superRefine((v, ctx) => {
      if (typeof v.selectedIndex === 'number' && v.selectedIndex >= v.accounts.length) {
        ctx.addIssue({
          code: 'custom',
          path: ['selectedIndex'],
          message: 'Selected account index is out of range.'
        })
      }
    })

export const AccountRosterImportV1ParamsSchema = lazyZodSchema(() =>
  z
    .object({
      version: z.literal(1),
      claude: withBoundedSelection(ClaudeImportRowSchema).optional(),
      codex: withBoundedSelection(CodexImportRowSchema).optional(),
      automaticAccountSwitching: z.boolean().optional()
    })
    .strict()
)

export type ClaudeRosterImportRow = z.infer<typeof ClaudeImportRowSchema>
export type CodexRosterImportRow = z.infer<typeof CodexImportRowSchema>
export type AccountRosterImportV1Params = z.infer<typeof AccountRosterImportV1ParamsSchema>
export type AccountRosterReasonCode =
  | 'duplicateInSource'
  | 'missingIdentity'
  | 'ambiguousTarget'
  | 'identityConflict'
  | 'windowsUnsupported'
  | 'providerFailed'

export type AccountRosterRowOutcome = {
  provider: 'claude' | 'codex'
  index: number
  targetAccountId: string | null
  status: 'added' | 'kept' | 'skipped' | 'failed'
  needsSignIn: boolean
  reason?: AccountRosterReasonCode
}

export type AccountRosterProviderResult = {
  outcomes: AccountRosterRowOutcome[]
  selectionRevision: number
  selectedTargetAccountId: string | null
}

export type AccountRosterImportV1Result = {
  claude?: AccountRosterProviderResult
  codex?: AccountRosterProviderResult
  automaticAccountSwitchingApplied: boolean
}
