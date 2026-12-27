import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  MAX_ORCAD_MIGRATION_BLOBS,
  OrcadMigrationBlobDescriptorSchema
} from '../../orcad-migration/orcad-migration-blob-transfer'

// Let the handler parse/digest-check the manifest so malformed input receives a migration-specific refusal.
export const OrcadMigrationCatalogParams = lazyZodSchema(() => z.object({ manifest: z.unknown() }))

// Optional: sent only to a blob-channel destination, so SSH and older peers see `{ manifest }`.
export const OrcadMigrationCommitCatalogParams = lazyZodSchema(() =>
  OrcadMigrationCatalogParams.extend({
    expectedBlobs: z
      .array(OrcadMigrationBlobDescriptorSchema)
      .max(MAX_ORCAD_MIGRATION_BLOBS)
      .optional()
  })
)

export const OrcadMigrationStayedTabsParams = lazyZodSchema(() =>
  z.object({
    migrationId: z.string().min(1).max(256),
    worktreeId: z.string().min(1).max(8_192),
    // The import checks it row by row, and answers which rows it left out.
    session: z.unknown()
  })
)

// The manifest's identity alone, for a request the whole manifest would overflow.
export const OrcadMigrationCatalogReferenceParams = lazyZodSchema(() =>
  z.object({
    migrationId: z.string().min(1).max(256),
    manifestSha256: z.string().regex(/^[a-f0-9]{64}$/)
  })
)
