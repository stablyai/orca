import { z } from 'zod'
import { lazyZodSchema, unwrapLazyZodSchema } from '../../schema/lazy-zod-schema'
import { RepoSelector } from './github-repo-target-params'
import { requiredString } from '../rpc-param-primitives'

export const BindableAccounts = lazyZodSchema(() =>
  unwrapLazyZodSchema(RepoSelector).extend({
    refreshCapability: z.boolean().optional()
  })
)

export const ValidateAccountBinding = lazyZodSchema(() =>
  unwrapLazyZodSchema(RepoSelector).extend({
    host: requiredString('Missing host'),
    user: requiredString('Missing user')
  })
)
