import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { requiredString } from '../rpc-param-primitives'
import { NOTION_COMMENT_MAX_LENGTH } from '../../notion/notion-write-back'

export const Connect = lazyZodSchema(() =>
  z.object({
    token: requiredString('Integration token is required')
  })
)

export const GetDataSourceSchema = lazyZodSchema(() =>
  z.object({
    dataSourceId: requiredString('Database id is required')
  })
)

export const ListTasks = lazyZodSchema(() =>
  z.object({
    repoId: requiredString('Repo id is required').nullable(),
    query: z.string().max(200).optional(),
    cursor: z.string().optional()
  })
)

export const GetTask = lazyZodSchema(() =>
  z.object({
    repoId: requiredString('Repo id is required').nullable(),
    pageId: requiredString('Page id is required')
  })
)

export const UpdateTaskStatus = lazyZodSchema(() =>
  z.object({
    repoId: requiredString('Repo id is required').nullable(),
    pageId: requiredString('Page id is required'),
    optionId: requiredString('Status is required')
  })
)

export const AddTaskComment = lazyZodSchema(() =>
  z.object({
    repoId: requiredString('Repo id is required').nullable().optional(),
    pageId: requiredString('Page id is required'),
    body: requiredString('Comment is required').pipe(z.string().max(NOTION_COMMENT_MAX_LENGTH))
  })
)

// The mapping store validates the mapping body itself.
export const SetTaskMapping = lazyZodSchema(() =>
  z.object({
    repoId: requiredString('Repo id is required').nullable(),
    mapping: z.unknown()
  })
)
