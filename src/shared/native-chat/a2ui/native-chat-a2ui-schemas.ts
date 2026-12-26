// A2UI wire envelopes as an envelope router: identify each message's kind, surfaceId and version.
// web_core validates the component graph deeply at render time, so unknown keys pass through
// (journal open-union philosophy) and component shapes stay loose.

import * as z from 'zod'

// The official v0.9 wire writes the v prefix; web_core's normalizeVersionString strips it, so both forms ride.
export const A2uiVersionSchema = z.union([z.literal('1.0'), z.literal('0.9'), z.literal('v0.9')])

// Identity only — the deep check belongs to web_core at render time.
const A2uiComponentSchema = z.looseObject({ id: z.string(), component: z.string() })

export const A2uiCreateSurfaceSchema = z.looseObject({
  surfaceId: z.string(),
  catalogId: z.string(),
  components: z.array(A2uiComponentSchema),
  dataModel: z.unknown().optional()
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
export type A2uiUpdateComponents = z.infer<typeof A2uiUpdateComponentsSchema>
export type A2uiUpdateDataModel = z.infer<typeof A2uiUpdateDataModelSchema>
export type A2uiDeleteSurface = z.infer<typeof A2uiDeleteSurfaceSchema>

// Version is required on every envelope — web_core's VersionAdapterFactory resolves it per payload.
// The union is on which envelope key is present; an object carrying no known key routes nowhere.
export const A2uiMessageSchema = z.union([
  z.looseObject({ version: A2uiVersionSchema, createSurface: A2uiCreateSurfaceSchema }),
  z.looseObject({ version: A2uiVersionSchema, updateComponents: A2uiUpdateComponentsSchema }),
  z.looseObject({ version: A2uiVersionSchema, updateDataModel: A2uiUpdateDataModelSchema }),
  z.looseObject({ version: A2uiVersionSchema, deleteSurface: A2uiDeleteSurfaceSchema })
])

export type A2uiWireMessage = z.infer<typeof A2uiMessageSchema>
