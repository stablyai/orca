import * as z from 'zod'
import { MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH } from '../../agent-accounts/managed-account-display-names'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const ACCOUNT_ROSTER_IMPORT_METHOD = 'accounts.importRoster'
export const ACCOUNT_ROSTER_IMPORT_CAPABILITY = 'accounts.importRoster.v1'
export const ACCOUNT_ROSTER_MAX_ROWS = 64
export const ACCOUNT_ROSTER_MAX_PAYLOAD_BYTES = 64 * 1024

export const hasControlChar = (v: string): boolean =>
  [...v].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)

const textEncoder = new TextEncoder()
export const fitsRosterPayloadLimit = (value: unknown): boolean =>
  textEncoder.encode(JSON.stringify(value)).byteLength <= ACCOUNT_ROSTER_MAX_PAYLOAD_BYTES

const safeText = (max: number) =>
  z
    .string()
    .max(max)
    .refine((v) => !hasControlChar(v), 'Control characters are not allowed.')
    .transform((v) => v.trim())
    .refine((v) => v.length >= 1, 'Value must not be empty.')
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
    .refine(
      (v) => typeof v.selectedIndex !== 'number' || v.selectedIndex < v.accounts.length,
      'Selected account index is out of range.'
    )

const safeUuid = safeText(64).refine(
  (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v),
  'Invalid profile UUID.'
)

const UsageKeysImportSchema = z
  .object({
    minimaxApiKey: optionalSafeText(512),
    zcodePlanApiKey: optionalSafeText(512)
  })
  .strict()

const DevinImportRowSchema = z
  .object({
    id: safeUuid,
    label: safeText(120),
    paused: z.boolean(),
    windsurfApiKey: optionalSafeText(512)
  })
  .strict()

const OpenCodeImportKeySchema = z
  .object({
    integrationId: safeText(128),
    key: safeText(512)
  })
  .strict()

const OpenCodeImportRowSchema = z
  .object({
    id: safeUuid,
    label: safeText(120),
    paused: z.boolean(),
    keys: z.array(OpenCodeImportKeySchema).max(ACCOUNT_ROSTER_MAX_ROWS),
    missingIntegrations: z.array(safeText(128)).max(ACCOUNT_ROSTER_MAX_ROWS).optional()
  })
  .strict()

export const AccountRosterImportV1ParamsSchema = lazyZodSchema(() =>
  z
    .object({
      version: z.literal(1),
      claude: withBoundedSelection(ClaudeImportRowSchema).optional(),
      codex: withBoundedSelection(CodexImportRowSchema).optional(),
      usageKeys: UsageKeysImportSchema.optional(),
      devin: withBoundedSelection(DevinImportRowSchema).optional(),
      opencode: withBoundedSelection(OpenCodeImportRowSchema).optional(),
      automaticAccountSwitching: z.boolean().optional()
    })
    .strict()
    .refine(fitsRosterPayloadLimit, 'Account copy request exceeds the maximum allowed size.')
)

export type ClaudeRosterImportRow = z.infer<typeof ClaudeImportRowSchema>
export type CodexRosterImportRow = z.infer<typeof CodexImportRowSchema>
export type UsageKeysImportParams = z.infer<typeof UsageKeysImportSchema>
export type DevinRosterImportRow = z.infer<typeof DevinImportRowSchema>
export type OpenCodeRosterImportRow = z.infer<typeof OpenCodeImportRowSchema>
export type AccountRosterImportV1Params = z.infer<typeof AccountRosterImportV1ParamsSchema>
export type AccountRosterReasonCode =
  | 'duplicateInSource'
  | 'missingIdentity'
  | 'ambiguousTarget'
  | 'ambiguousLabel'
  | 'identityConflict'
  | 'capacityReached'
  | 'unownedPath'
  | 'noUsagePoller'
  | 'occupied'
  | 'importerUnavailable'
  | 'windowsUnsupported'
  | 'providerFailed'
export type AccountRosterRowOutcome = {
  provider: 'claude' | 'codex' | 'devin' | 'opencode'
  index: number
  targetAccountId: string | null
  status: 'added' | 'kept' | 'skipped' | 'failed'
  needsSignIn: boolean
  missingIntegrations?: string[]
  reason?: AccountRosterReasonCode
}
export type UsageKeyImportOutcome = {
  status: 'added' | 'kept' | 'skipped' | 'failed'
  protection?: string | null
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
  devin?: AccountRosterProviderResult
  opencode?: AccountRosterProviderResult
  usageKeys?: { minimax?: UsageKeyImportOutcome; zcodePlan?: UsageKeyImportOutcome }
  automaticAccountSwitchingApplied: boolean
}
