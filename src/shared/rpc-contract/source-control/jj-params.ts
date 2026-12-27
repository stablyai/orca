import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { WorktreeSelector } from './git-core-params'

export const JjWorkspaceParams = lazyZodSchema(() => WorktreeSelector.extend({}))
