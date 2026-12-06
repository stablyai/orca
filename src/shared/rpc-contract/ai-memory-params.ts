import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  aiMemoryCreateProjectInputSchema,
  aiMemoryExportInputSchema,
  aiMemoryGetStatusInputSchema,
  aiMemoryImportInputSchema,
  aiMemoryLinkRepoInputSchema,
  aiMemoryMaintenanceInputSchema,
  aiMemoryProjectRefSchema,
  aiMemoryReadPageInputSchema,
  aiMemorySearchInputSchema,
  aiMemorySetupInputSchema,
  aiMemoryUnlinkRepoInputSchema,
  aiMemoryUpdateConfigInputSchema,
  aiMemoryWritePageInputSchema
} from '../ai-memory/ai-memory-schemas'

export const AiMemoryEmptyParams = lazyZodSchema(() => z.object({}))
export const AiMemoryGetStatusParams = aiMemoryGetStatusInputSchema
export const AiMemoryUpdateConfigParams = aiMemoryUpdateConfigInputSchema
export const AiMemoryCreateProjectParams = aiMemoryCreateProjectInputSchema
export const AiMemoryLinkRepoParams = aiMemoryLinkRepoInputSchema
export const AiMemoryUnlinkRepoParams = aiMemoryUnlinkRepoInputSchema
export const AiMemoryProjectRefParams = aiMemoryProjectRefSchema
export const AiMemoryReadPageParams = aiMemoryReadPageInputSchema
export const AiMemoryWritePageParams = aiMemoryWritePageInputSchema
export const AiMemorySearchParams = aiMemorySearchInputSchema
export const AiMemoryExportParams = aiMemoryExportInputSchema
export const AiMemoryImportParams = aiMemoryImportInputSchema
export const AiMemoryMaintenanceParams = aiMemoryMaintenanceInputSchema
export const AiMemorySetupParams = aiMemorySetupInputSchema
