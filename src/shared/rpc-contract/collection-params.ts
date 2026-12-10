import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { OptionalFiniteNumber, OptionalString, requiredString } from './rpc-param-primitives'

export const CollectionCreate = lazyZodSchema(() =>
  z.object({
    name: requiredString('Missing collection name'),
    color: z.string().nullable().optional()
  })
)

export const CollectionUpdate = lazyZodSchema(() =>
  z.object({
    collectionId: requiredString('Missing collection id'),
    updates: z.object({
      name: OptionalString,
      color: z.string().nullable().optional(),
      isCollapsed: z.boolean().optional(),
      order: OptionalFiniteNumber
    })
  })
)

export const CollectionSelector = lazyZodSchema(() =>
  z.object({
    collectionId: requiredString('Missing collection id')
  })
)
