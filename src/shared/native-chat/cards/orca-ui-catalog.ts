// A2UI v1.0 (a2ui.org/specification/v1_0) basic catalog plus Orca's chart, metric, key-value and table
// components, as zod schemas that mirror the spec's JSON Schema strictness.

import * as z from 'zod'
import { ORCA_UI_PROTOCOL_VERSION } from './orca-ui-fence'
import { ORCA_UI_CATALOG_ID, OrcaUiMetadata, orcaUiComponentSchema } from './orca-ui-components'

export { ORCA_UI_PROTOCOL_VERSION } from './orca-ui-fence'
export {
  A2UI_BASIC_CATALOG_ID,
  ORCA_UI_CATALOG_ID,
  ORCA_UI_UNSUPPORTED_COMPONENTS,
  isOrcaUiCatalogId,
  orcaUiChildIds
} from './orca-ui-components'

const Component = z
  .looseObject({ id: z.string(), component: z.string() })
  .superRefine((value, ctx) => {
    if (value.component === 'Surface') {
      ctx.addIssue({ code: 'custom', path: ['component'], message: 'Surface is reserved' })
      return
    }
    const catalog =
      typeof value['@catalogId'] === 'string' ? value['@catalogId'] : ORCA_UI_CATALOG_ID
    const schema = orcaUiComponentSchema(value.component, catalog)
    if (!schema) {
      ctx.addIssue({
        code: 'custom',
        path: ['component'],
        message: `Unknown component "${value.component}"`
      })
      return
    }
    const parsed = schema.safeParse(value)
    for (const issue of parsed.success ? [] : parsed.error.issues) {
      ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message })
    }
  })

const ComponentsList = z.array(Component).min(1)
const version = z.literal(ORCA_UI_PROTOCOL_VERSION)

export const OrcaUiMessageSchema = z.union([
  z.strictObject({
    version,
    createSurface: z.strictObject({
      surfaceId: z.string(),
      catalogId: z.string().optional(),
      sendDataModel: z.boolean().optional(),
      components: ComponentsList.optional(),
      dataModel: z.record(z.string(), z.unknown()).optional(),
      metadata: OrcaUiMetadata.optional()
    })
  }),
  z.strictObject({
    version,
    updateComponents: z.strictObject({ surfaceId: z.string(), components: ComponentsList })
  }),
  z.strictObject({
    version,
    updateDataModel: z.strictObject({
      surfaceId: z.string(),
      path: z.string().optional(),
      value: z.unknown()
    })
  }),
  z.strictObject({ version, deleteSurface: z.strictObject({ surfaceId: z.string() }) })
])

export type OrcaUiComponent = { id: string; component: string } & Record<string, unknown>

export type OrcaUiMessage =
  | {
      version: '1.0'
      createSurface: {
        surfaceId: string
        catalogId?: string
        sendDataModel?: boolean
        components?: OrcaUiComponent[]
        dataModel?: Record<string, unknown>
      }
    }
  | { version: '1.0'; updateComponents: { surfaceId: string; components: OrcaUiComponent[] } }
  | { version: '1.0'; updateDataModel: { surfaceId: string; path?: string; value?: unknown } }
  | { version: '1.0'; deleteSurface: { surfaceId: string } }

export function orcaUiMessageSurfaceId(message: OrcaUiMessage): string {
  if ('createSurface' in message) {
    return message.createSurface.surfaceId
  }
  if ('updateComponents' in message) {
    return message.updateComponents.surfaceId
  }
  return 'updateDataModel' in message
    ? message.updateDataModel.surfaceId
    : message.deleteSurface.surfaceId
}
