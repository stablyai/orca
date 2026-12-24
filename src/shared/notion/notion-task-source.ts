import type { NotionOrganisationArgs } from './notion-types'

/** How Notion databases (data sources) map onto Quibo tasks, per workspace and per repo. */

export const NOTION_STATUS_BUCKETS = ['todo', 'in_progress', 'done'] as const
export type NotionStatusBucket = (typeof NOTION_STATUS_BUCKETS)[number]

export type NotionTaskSource = {
  dataSourceId: string
  dataSourceName: string
  statusPropertyId: string | null
  assigneePropertyId: string | null
  priorityPropertyId: string | null
  /** Only tasks whose assignee (people) property contains one of these Notion user ids; empty means all. */
  assigneeUserIds?: string[]
  /**
   * For databases that also assign through a relation to a people directory: tasks whose relation
   * contains one of these pages match too, even with an empty people property.
   */
  assigneeRelation?: { property: string; pageIds: string[] }
  /** Blocks status changes and comments from Quibo; absent means writable. */
  readOnly?: boolean
  /** Keyed by status option id, so renaming an option in Notion keeps its bucket. */
  statusBuckets: Record<string, NotionStatusBucket>
}

export type NotionTaskMappings = {
  default: NotionTaskSource | null
  /** Per-repo overrides keyed by repo id. */
  repos: Record<string, NotionTaskSource>
}

export type NotionDataSourceSummary = { id: string; name: string }

export type NotionPropertySummary = { id: string; name: string }

export type NotionStatusOption = {
  id: string
  name: string
  suggestedBucket: NotionStatusBucket | null
}

export type NotionStatusProperty = NotionPropertySummary & {
  type: 'status' | 'select'
  options: NotionStatusOption[]
}

export type NotionDataSourceSchema = {
  statusProperties: NotionStatusProperty[]
  peopleProperties: NotionPropertySummary[]
  selectProperties: NotionPropertySummary[]
}

export type NotionListDataSourcesResult =
  | { ok: true; dataSources: NotionDataSourceSummary[]; truncated: boolean }
  | { ok: false; error: string }

export type NotionDataSourceSchemaResult =
  | { ok: true; schema: NotionDataSourceSchema }
  | { ok: false; error: string }

export type NotionGetDataSourceSchemaArgs = NotionOrganisationArgs & { dataSourceId: string }

/** A null repo id addresses the workspace default; a null mapping clears the entry. */
export type NotionSetTaskMappingArgs = NotionOrganisationArgs & {
  repoId: string | null
  mapping: NotionTaskSource | null
}

export type NotionSetTaskMappingResult =
  | { ok: true; mappings: NotionTaskMappings }
  | { ok: false; error: string }

export function isNotionObjectId(value: string): boolean {
  return /^[A-Za-z0-9-]+$/.test(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function optionalId(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

function isStatusBucket(value: unknown): value is NotionStatusBucket {
  return NOTION_STATUS_BUCKETS.some((bucket) => bucket === value)
}

/** Null means cleared and undefined means invalid. */
function assigneeUserIdsOf(value: unknown): { assigneeUserIds?: string[] } {
  const ids = Array.isArray(value)
    ? value.filter((id): id is string => typeof id === 'string' && isNotionObjectId(id))
    : []
  return ids.length > 0 ? { assigneeUserIds: ids } : {}
}

function assigneeRelationOf(value: unknown): Pick<NotionTaskSource, 'assigneeRelation'> {
  if (!isRecord(value)) {
    return {}
  }
  const property = optionalId(value.property)
  const pageIds = Array.isArray(value.pageIds)
    ? value.pageIds.filter((id): id is string => typeof id === 'string' && isNotionObjectId(id))
    : []
  return property && pageIds.length > 0 ? { assigneeRelation: { property, pageIds } } : {}
}

export function normalizeNotionTaskSource(value: unknown): NotionTaskSource | null | undefined {
  if (value === null) {
    return null
  }
  if (!isRecord(value)) {
    return undefined
  }
  const { dataSourceId, dataSourceName, statusBuckets } = value
  if (
    typeof dataSourceId !== 'string' ||
    !isNotionObjectId(dataSourceId) ||
    typeof dataSourceName !== 'string'
  ) {
    return undefined
  }
  const statusPropertyId = optionalId(value.statusPropertyId)
  const buckets = statusPropertyId && isRecord(statusBuckets) ? Object.entries(statusBuckets) : []
  return {
    dataSourceId,
    dataSourceName,
    statusPropertyId,
    assigneePropertyId: optionalId(value.assigneePropertyId),
    priorityPropertyId: optionalId(value.priorityPropertyId),
    ...assigneeUserIdsOf(value.assigneeUserIds),
    ...assigneeRelationOf(value.assigneeRelation),
    ...(value.readOnly === true ? { readOnly: true } : {}),
    statusBuckets: Object.fromEntries(
      buckets.filter((entry): entry is [string, NotionStatusBucket] => isStatusBucket(entry[1]))
    )
  }
}

export function normalizeNotionTaskMappings(value: unknown): NotionTaskMappings {
  const record = isRecord(value) ? value : {}
  const repos = isRecord(record.repos) ? Object.entries(record.repos) : []
  return {
    default: normalizeNotionTaskSource(record.default) ?? null,
    repos: Object.fromEntries(
      repos.flatMap(([repoId, entry]) => {
        const source = normalizeNotionTaskSource(entry)
        return source ? [[repoId, source]] : []
      })
    )
  }
}

/** The repo's own database, else the workspace default. */
export function isNotionTaskSourceReadOnly(source: NotionTaskSource | null): boolean {
  return source?.readOnly === true
}

export function resolveNotionTaskSource(
  mappings: NotionTaskMappings,
  repoId: string | null
): NotionTaskSource | null {
  return repoId !== null && Object.hasOwn(mappings.repos, repoId)
    ? mappings.repos[repoId]
    : mappings.default
}
