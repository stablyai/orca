// A2UI wire envelopes as an envelope router: identify each message's kind, surfaceId and version.
// web_core validates the component graph deeply at render time, so unknown keys pass through
// (journal open-union philosophy) and component shapes stay loose.

import * as z from 'zod'

import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// The official v0.9 wire writes the v prefix; web_core's normalizeVersionString strips it, so both forms ride.
export const A2uiVersionSchema = z.union([z.literal('1.0'), z.literal('0.9'), z.literal('v0.9')])

// Identity only — the deep check belongs to web_core at render time.
const A2uiComponentSchema = z.looseObject({ id: z.string(), component: z.string() })

// v1.0's createSurface carries components; v0.9 may send a bare create and ride components on updates.
// A function so the shared fields build inside the caller's call, not at module load.
const a2uiCreateSurfaceShape = () => ({
  surfaceId: z.string(),
  catalogId: z.string(),
  dataModel: z.unknown().optional()
})

export const A2uiCreateSurfaceSchema = z.looseObject({
  ...a2uiCreateSurfaceShape(),
  components: z.array(A2uiComponentSchema)
})

const A2uiBareCreateSurfaceSchema = z.looseObject({
  ...a2uiCreateSurfaceShape(),
  components: z.array(A2uiComponentSchema).optional()
})

export const A2uiUpdateComponentsSchema = z.looseObject({
  surfaceId: z.string(),
  components: z.array(A2uiComponentSchema)
})

export const A2uiUpdateDataModelSchema = z.looseObject({
  surfaceId: z.string(),
  path: z.string(),
  value: z.unknown()
})

export const A2uiDeleteSurfaceSchema = z.looseObject({ surfaceId: z.string() })

export type A2uiCreateSurface = z.infer<typeof A2uiCreateSurfaceSchema>

// Version is required on every envelope — web_core's VersionAdapterFactory resolves it per payload.
// The union is on which envelope key is present; an object carrying no known key routes nowhere.
// Exactly one operation key is required: a loose member would otherwise route
// {createSurface: null, deleteSurface: …} as a delete and leave the null for a dereference.
export const A2uiOperationKeys = [
  'createSurface',
  'updateComponents',
  'updateDataModel',
  'deleteSurface'
] as const

export const A2uiMessageSchema = lazyZodSchema(() =>
  z
    .union([
      z.looseObject({ version: z.literal('1.0'), createSurface: A2uiCreateSurfaceSchema }),
      z.looseObject({
        version: z.union([z.literal('0.9'), z.literal('v0.9')]),
        createSurface: A2uiBareCreateSurfaceSchema
      }),
      z.looseObject({ version: A2uiVersionSchema, updateComponents: A2uiUpdateComponentsSchema }),
      z.looseObject({ version: A2uiVersionSchema, updateDataModel: A2uiUpdateDataModelSchema }),
      z.looseObject({ version: A2uiVersionSchema, deleteSurface: A2uiDeleteSurfaceSchema })
    ])
    .refine((message) => A2uiOperationKeys.filter((key) => key in message).length === 1, {
      message: 'expected exactly one operation key'
    })
)

export type A2uiWireMessage = z.infer<typeof A2uiMessageSchema>
