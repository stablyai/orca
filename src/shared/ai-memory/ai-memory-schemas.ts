import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const aiMemoryProviderConfigSchema = lazyZodSchema(() =>
  z.object({
    serverUrl: z.string().trim(),
    dataDir: z.string().trim(),
    binaryPath: z.string().trim(),
    authToken: z.string().optional(),
    defaultWorkspace: z.string().trim().min(1)
  })
)

export const aiMemoryUpdateConfigInputSchema = lazyZodSchema(() =>
  z.object({
    activeProviderId: z.string().trim().min(1).optional(),
    providerId: z.string().trim().min(1).optional(),
    providerConfig: aiMemoryProviderConfigSchema.partial().optional()
  })
)

export const aiMemoryGetStatusInputSchema = lazyZodSchema(() =>
  z.object({
    providerConfig: aiMemoryProviderConfigSchema.partial().optional()
  })
)

export const aiMemoryProjectRefSchema = lazyZodSchema(() =>
  z.object({
    workspace: z.string().trim().min(1),
    project: z.string().trim().min(1)
  })
)

export const aiMemoryCreateProjectInputSchema = lazyZodSchema(() =>
  z.object({
    workspace: z.string().trim().min(1),
    project: z.string().trim().min(1),
    repoPath: z.string().trim().optional()
  })
)

export const aiMemoryLinkRepoInputSchema = lazyZodSchema(() =>
  z.object({
    repoId: z.string().trim().min(1),
    repoPath: z.string().trim().min(1),
    repoName: z.string().trim().min(1),
    workspace: z.string().trim().min(1),
    project: z.string().trim().min(1),
    writeMarkerFile: z.boolean().optional()
  })
)

export const aiMemoryUnlinkRepoInputSchema = lazyZodSchema(() =>
  z.object({
    repoId: z.string().trim().min(1),
    repoPath: z.string().trim().min(1),
    removeMarkerFile: z.boolean().optional()
  })
)

export const aiMemoryReadPageInputSchema = lazyZodSchema(() =>
  z.object({
    workspace: z.string().trim().min(1),
    project: z.string().trim().min(1),
    path: z.string().trim().min(1)
  })
)

export const aiMemoryWritePageInputSchema = lazyZodSchema(() =>
  z.object({
    workspace: z.string().trim().min(1),
    project: z.string().trim().min(1),
    path: z.string().trim().min(1),
    title: z.string().trim().min(1),
    kind: z.string().trim().optional(),
    content: z.string(),
    pinned: z.boolean().optional()
  })
)

export const aiMemorySearchInputSchema = lazyZodSchema(() =>
  z.object({
    workspace: z.string().trim().min(1),
    project: z.string().trim().min(1),
    query: z.string().trim().min(1),
    limit: z.number().int().min(1).max(100).optional()
  })
)

export const aiMemoryExportInputSchema = lazyZodSchema(() =>
  z.object({
    workspace: z.string().trim().min(1),
    project: z.string().trim().min(1),
    format: z.enum(['okf-archive', 'backup-archive', 'markdown-folder']),
    destinationPath: z.string().trim().min(1)
  })
)

export const aiMemoryImportInputSchema = lazyZodSchema(() =>
  z.object({
    workspace: z.string().trim().min(1),
    project: z.string().trim().min(1),
    format: z.enum([
      'okf-archive',
      'backup-archive',
      'claude-memory',
      'omc-wiki',
      'markdown-folder'
    ]),
    sourcePath: z.string().trim().min(1),
    dryRun: z.boolean().optional(),
    pinned: z.boolean().optional()
  })
)

export const aiMemoryMaintenanceInputSchema = lazyZodSchema(() =>
  z.object({
    workspace: z.string().trim().min(1),
    project: z.string().trim().min(1),
    action: z.enum(['lint', 'consolidate', 'auto-improve', 'forget-sweep', 'reindex', 'bootstrap'])
  })
)

export const aiMemorySetupInputSchema = lazyZodSchema(() =>
  z.object({
    action: z.enum(['install', 'setup', 'install-and-setup'])
  })
)

export const aiMemoryPickPathInputSchema = lazyZodSchema(() =>
  z.object({
    mode: z.enum(['open-file', 'open-directory', 'save-file']),
    title: z.string().optional(),
    defaultPath: z.string().optional(),
    filters: z
      .array(
        z.object({
          name: z.string(),
          extensions: z.array(z.string())
        })
      )
      .optional()
  })
)
