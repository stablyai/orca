import { parseDocument, stringify } from 'yaml'
import {
  MAX_ORCA_YAML_ALIAS_COUNT,
  MAX_ORCA_YAML_BYTES
} from '../../workspace-setup/orca-yaml-file-limit'
import { OrchestrationChartBlueprintSchema, type OrchestrationChartBlueprint } from './chart-schema'

export const CHART_YAML_MAX_BYTES = MAX_ORCA_YAML_BYTES

export type ChartYamlParseError = {
  path: string
  message: string
  line?: number
}

export type ChartYamlParseResult =
  | { ok: true; blueprint: OrchestrationChartBlueprint }
  | { ok: false; errors: ChartYamlParseError[] }

export function serializeChartToYaml(blueprint: OrchestrationChartBlueprint): string {
  const canonical: OrchestrationChartBlueprint = {
    schemaVersion: blueprint.schemaVersion,
    id: blueprint.id,
    slug: blueprint.slug,
    name: blueprint.name,
    shape: blueprint.shape,
    scope: blueprint.scope,
    ...(blueprint.projectId ? { projectId: blueprint.projectId } : {}),
    seats: blueprint.seats,
    edges: blueprint.edges,
    updatedAt: blueprint.updatedAt
  }
  return stringify(canonical, { lineWidth: 100 })
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function parseChartFromYaml(
  raw: string,
  options?: {
    maxBytes?: number
    fallbackMeta?: Partial<
      Pick<OrchestrationChartBlueprint, 'id' | 'slug' | 'scope' | 'projectId' | 'updatedAt'>
    >
  }
): ChartYamlParseResult {
  const maxBytes = options?.maxBytes ?? CHART_YAML_MAX_BYTES
  const byteLength = new TextEncoder().encode(raw).byteLength
  if (byteLength > maxBytes) {
    return {
      ok: false,
      errors: [
        {
          path: '$',
          message: `Chart YAML (${byteLength} bytes) exceeds maximum allowed size (${maxBytes} bytes).`
        }
      ]
    }
  }

  const doc = parseDocument(raw, {
    schema: 'core',
    uniqueKeys: true
  })
  if (doc.errors.length > 0) {
    return {
      ok: false,
      errors: doc.errors.map((err) => ({
        path: '$',
        message: err.message,
        ...(err.linePos?.[0]?.line !== undefined ? { line: err.linePos[0].line } : {})
      }))
    }
  }

  let jsValue: unknown
  try {
    jsValue = doc.toJS({ maxAliasCount: MAX_ORCA_YAML_ALIAS_COUNT })
  } catch (err) {
    return {
      ok: false,
      errors: [
        {
          path: '$',
          message: err instanceof Error ? err.message : 'Failed to evaluate YAML document.'
        }
      ]
    }
  }

  if (!isPlainObject(jsValue)) {
    return {
      ok: false,
      errors: [{ path: '$', message: 'Chart YAML root must be a mapping object.' }]
    }
  }

  const fallback = options?.fallbackMeta
  const candidate = {
    schemaVersion: 1,
    ...(fallback?.id && jsValue.id === undefined ? { id: fallback.id } : {}),
    ...(fallback?.slug && jsValue.slug === undefined ? { slug: fallback.slug } : {}),
    ...(fallback?.scope && jsValue.scope === undefined ? { scope: fallback.scope } : {}),
    ...(fallback?.projectId && jsValue.projectId === undefined
      ? { projectId: fallback.projectId }
      : {}),
    ...(fallback?.updatedAt && jsValue.updatedAt === undefined
      ? { updatedAt: fallback.updatedAt }
      : {}),
    ...jsValue
  }

  const parsed = OrchestrationChartBlueprintSchema.safeParse(candidate)
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => ({
        path: issue.path.length > 0 ? issue.path.map(String).join('.') : '$',
        message: issue.message
      }))
    }
  }

  return { ok: true, blueprint: parsed.data }
}
