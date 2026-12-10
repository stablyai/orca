import { z } from 'zod'
import { isPluginRepositoryPath } from '../plugins/installation/plugin-path-safety'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const LANGUAGE_NAVIGATION_MAX_DOCUMENTS = 128
export const LANGUAGE_NAVIGATION_MAX_DOCUMENT_TEXT = 2 * 1024 * 1024
export const LANGUAGE_NAVIGATION_MAX_SNAPSHOT_TEXT = 4 * 1024 * 1024

const workspaceId = lazyZodSchema(() => z.string().min(1).max(4096))
const providerId = lazyZodSchema(() => z.string().min(1).max(256))
export function isLanguageNavigationRelativePath(path: string): boolean {
  return path.length <= 4096 && isPluginRepositoryPath(path)
}

const relativePath = lazyZodSchema(() => z.string().refine(isLanguageNavigationRelativePath))

export const languageNavigationPositionSchema = lazyZodSchema(() =>
  z.strictObject({
    line: z.number().int().nonnegative(),
    character: z.number().int().nonnegative()
  })
)

const range = lazyZodSchema(() =>
  z.strictObject({
    start: languageNavigationPositionSchema,
    end: languageNavigationPositionSchema
  })
)

const location = lazyZodSchema(() => z.strictObject({ relativePath, range }))
const document = lazyZodSchema(() =>
  z.strictObject({
    relativePath,
    languageId: z.string().min(1).max(64),
    version: z.number().int().nonnegative(),
    text: z.string().max(LANGUAGE_NAVIGATION_MAX_DOCUMENT_TEXT)
  })
)

export const languageNavigationRequestIdSchema = lazyZodSchema(() =>
  z.strictObject({ requestId: z.string().min(1).max(128) })
)

export const languageNavigationReleaseSchema = lazyZodSchema(() =>
  z.strictObject({
    workspaceId,
    runtimeEnvironmentId: z.string().min(1).max(512).nullable().optional(),
    expectedEnvironmentPairingRevision: z.number().int().nonnegative().optional()
  })
)

export const languageNavigationServerQuerySchema = lazyZodSchema(() =>
  z
    .strictObject({
      workspaceId,
      providerId,
      relativePath,
      position: languageNavigationPositionSchema.optional(),
      kind: z.enum([
        'references',
        'implementation',
        'definition',
        'diagnostic',
        'completion',
        'completionResolve'
      ]),
      includeDeclaration: z.boolean().optional(),
      completionId: z.string().min(1).max(128).optional(),
      documents: z.array(document).max(LANGUAGE_NAVIGATION_MAX_DOCUMENTS)
    })
    .refine(({ kind, position, completionId }) =>
      kind === 'completionResolve'
        ? completionId !== undefined
        : completionId === undefined && (kind === 'diagnostic' || position !== undefined)
    )
    .refine(
      ({ documents }) =>
        new Set(documents.map((entry) => entry.relativePath)).size === documents.length &&
        documents.reduce((length, entry) => length + entry.text.length, 0) <=
          LANGUAGE_NAVIGATION_MAX_SNAPSHOT_TEXT
    )
)

export const languageNavigationQuerySchema = lazyZodSchema(() =>
  languageNavigationServerQuerySchema.safeExtend({
    ...languageNavigationReleaseSchema.shape,
    ...languageNavigationRequestIdSchema.shape
  })
)

const clientSession = lazyZodSchema(() => z.uuid())

export const languageNavigationRemoteQuerySchema = lazyZodSchema(() =>
  languageNavigationServerQuerySchema.safeExtend({
    clientSession,
    providerVersion: z.string().min(1).max(128)
  })
)

export const languageNavigationRemoteReleaseSchema = lazyZodSchema(() =>
  z.strictObject({ workspaceId, clientSession, providerId: providerId.optional() })
)

export const languageDiagnosticSchema = lazyZodSchema(() =>
  z.object({
    range,
    severity: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
    code: z.union([z.string().max(128), z.number()]).optional(),
    source: z.string().max(128).optional(),
    message: z.string().min(1).max(16_384)
  })
)

const diagnosticItems = lazyZodSchema(() => z.array(languageDiagnosticSchema).max(1_000))

export const languageAutoImportEditSchema = lazyZodSchema(() =>
  z.object({ range, newText: z.string().max(16_384) })
)

export const languageAutoImportCompletionSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1).max(128),
    label: z.string().min(1).max(1024),
    source: z.string().min(1).max(4096),
    kind: z.number().int().min(1).max(25).optional(),
    sortText: z.string().max(1024).optional(),
    insertText: z.string().max(4096).optional(),
    textEdit: languageAutoImportEditSchema.optional()
  })
)

export const languageNavigationResultSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('ok'),
      locations: z.array(location).max(10_000),
      truncated: z.literal(true).optional()
    }),
    z.strictObject({
      kind: z.literal('diagnostics'),
      items: z.union([diagnosticItems, z.literal('unavailable')]),
      lint: z.union([diagnosticItems, z.literal('pending')]).optional()
    }),
    z.strictObject({
      kind: z.literal('completions'),
      items: z.array(languageAutoImportCompletionSchema).max(500)
    }),
    z.strictObject({
      kind: z.literal('completionEdits'),
      edits: z.array(languageAutoImportEditSchema).max(32)
    }),
    z.strictObject({ kind: z.literal('unavailable') })
  ])
)

export type LanguageNavigationQuery = z.infer<typeof languageNavigationQuerySchema>
export type LanguageNavigationServerQuery = z.infer<typeof languageNavigationServerQuerySchema>
export type LanguageNavigationRelease = z.infer<typeof languageNavigationReleaseSchema>
export type LanguageNavigationPosition = z.infer<typeof languageNavigationPositionSchema>
export type LanguageNavigationLocation = z.infer<typeof location>
export type LanguageNavigationDocument = z.infer<typeof document>
export type LanguageNavigationResult = z.infer<typeof languageNavigationResultSchema>
export type LanguageAutoImportEdit = z.infer<typeof languageAutoImportEditSchema>
export type LanguageAutoImportCompletion = z.infer<typeof languageAutoImportCompletionSchema>

export type LanguageNavigationProviderMetadata = {
  id: string
  revision?: string
  extensions: string[]
  documents: Record<string, string>
  diagnostics?: boolean
}
