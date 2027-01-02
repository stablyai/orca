// Pure selected-view grouping/sorting keeps desktop/mobile order independent of fetch order.
import type {
  GitHubProjectField,
  GitHubProjectRow,
  GitHubProjectSort,
  GitHubProjectTable
} from './project-types'

import { compareDisplayName } from '../../worktree/display-name-order'
import {
  projectContentField,
  projectContentFieldLabel,
  projectContentFieldSortValue
} from './project-content-field'
import { localTodayAsUtcMidnightMs } from './project-roadmap-timeline'

export type ProjectGroup = {
  key: string
  label: string
  /** Iteration metadata for headers that render a date range + Current pill. */
  iteration: {
    startDate: string
    duration: number
    completed: boolean
  } | null
  rows: GitHubProjectRow[]
}

export const EMPTY_PROJECT_GROUP_KEY = '__empty__'

type ProjectFieldValue = GitHubProjectRow['fieldValuesByFieldId'][string]

/** False for anything that renders as an empty cell — absent, or present with a blank payload. */
function hasNonEmptyFieldValue(value: ProjectFieldValue | undefined): boolean {
  if (!value) {
    return false
  }
  switch (value.kind) {
    case 'users':
      return Boolean(value.users[0]?.login)
    case 'labels':
      return Boolean(value.labels[0]?.name)
    case 'text':
      return value.text.trim().length > 0
    case 'date':
      return value.date.trim().length > 0
    case 'iteration':
    case 'number':
    case 'single-select':
      return true
  }
}

// Finite sentinels avoid Infinity - Infinity yielding NaN and skipping sort tie-breaks.
const UNKNOWN_INDEX_SENTINEL = Number.MAX_SAFE_INTEGER

type FieldOrderIndex = {
  ids: ReadonlyMap<string, number>
  names: ReadonlyMap<string, number>
}

function firstIndexByKey(keys: readonly string[]): ReadonlyMap<string, number> {
  const indices = new Map<string, number>()
  keys.forEach((key, index) => {
    if (!indices.has(key)) {
      indices.set(key, index)
    }
  })
  return indices
}

function createFieldOrderIndex(field: GitHubProjectField): FieldOrderIndex {
  if (field.kind === 'iteration') {
    return { ids: firstIndexByKey((field.iterations ?? []).map(({ id }) => id)), names: new Map() }
  }
  const options = field.kind === 'single-select' ? (field.options ?? []) : []
  const ranked = field.kind === 'single-select' ? (field.issueFieldOptions ?? options) : options
  return {
    ids: firstIndexByKey(ranked.map(({ id }) => id)),
    names: firstIndexByKey(options.map(({ name }) => name))
  }
}

// Issue-field values can carry option ids that differ from the project field's own options.
function singleSelectOrder(
  order: FieldOrderIndex,
  value: Extract<ProjectFieldValue, { kind: 'single-select' }>
): number | undefined {
  return order.ids.get(value.optionId) ?? order.names.get(value.name)
}

// Issue-field values join the project option of the same name.
function singleSelectGroupKey(
  field: Extract<GitHubProjectField, { kind: 'single-select' }>,
  order: FieldOrderIndex,
  value: Extract<ProjectFieldValue, { kind: 'single-select' }>
): string {
  const options = field.options ?? []
  if (!value.name || options.some(({ id }) => id === value.optionId)) {
    return value.optionId
  }
  return options[order.names.get(value.name) ?? -1]?.id ?? `name:${value.name}`
}

// Preserve the mobile mirror's fallback for partial ordering metadata.
function getFieldValueForGrouping(
  row: GitHubProjectRow,
  field: GitHubProjectField,
  orderIndex: FieldOrderIndex
): { key: string; label: string; orderHint: number; iteration: ProjectGroup['iteration'] } {
  const contentValue = projectContentField(row.content, field.dataType)
  if (contentValue && contentValue.kind !== 'linked') {
    const label = projectContentFieldLabel(contentValue)
    const order = projectContentFieldSortValue(contentValue)
    return {
      key: contentValue.kind === 'parent' ? contentValue.parent.url : `raw:${label}`,
      label,
      orderHint: typeof order === 'number' ? order : UNKNOWN_INDEX_SENTINEL - 1,
      iteration: null
    }
  }
  const value = contentValue === null ? undefined : row.fieldValuesByFieldId[field.id]
  if (!value || !hasNonEmptyFieldValue(value)) {
    return {
      key: EMPTY_PROJECT_GROUP_KEY,
      label: labelForEmpty(field),
      orderHint: UNKNOWN_INDEX_SENTINEL,
      iteration: null
    }
  }
  if (field.kind === 'iteration' && value.kind === 'iteration') {
    const iterations = field.iterations ?? []
    const idx = orderIndex.ids.get(value.iterationId) ?? -1
    const meta = iterations[idx]
    return {
      key: value.iterationId,
      label: value.title || meta?.title || 'Iteration',
      orderHint: idx === -1 ? UNKNOWN_INDEX_SENTINEL - 1 : idx,
      iteration: meta
        ? { startDate: meta.startDate, duration: meta.duration, completed: meta.completed }
        : null
    }
  }
  if (field.kind === 'single-select' && value.kind === 'single-select') {
    return {
      key: singleSelectGroupKey(field, orderIndex, value),
      label: value.name,
      orderHint: singleSelectOrder(orderIndex, value) ?? UNKNOWN_INDEX_SENTINEL - 1,
      iteration: null
    }
  }
  const label = deriveStringValue(value)
  return {
    key: `raw:${label}`,
    label,
    // Why: text collation misorders negative and decimal number labels.
    orderHint: value.kind === 'number' ? value.number : UNKNOWN_INDEX_SENTINEL - 1,
    iteration: null
  }
}

function labelForEmpty(field: GitHubProjectField): string {
  return `No ${field.name}`
}

type FieldValue = GitHubProjectRow['fieldValuesByFieldId'][string]

// The phone keeps only the logins of its users.
export function deriveStringValue(
  value:
    | Exclude<FieldValue, { kind: 'users' }>
    | { kind: 'users'; users: readonly { login: string }[] }
): string {
  switch (value.kind) {
    case 'text':
      return value.text
    case 'number':
      return String(value.number)
    case 'date':
      return value.date
    case 'single-select':
      return value.name
    case 'iteration':
      return value.title
    case 'labels':
      return value.labels.map((l) => l.name).join(', ')
    case 'users':
      return value.users.map((u) => u.login).join(', ')
  }
}

export function groupRows(
  table: GitHubProjectTable,
  rowsInOrder: GitHubProjectRow[]
): ProjectGroup[] {
  const groupField = table.selectedView.groupByFields[0]
  if (!groupField) {
    return [{ key: 'all', label: '', iteration: null, rows: rowsInOrder }]
  }
  return groupRowsByField(groupField, rowsInOrder)
}

/** Share field grouping between table/board so labels and ordering agree. */
export function groupRowsByField(
  groupField: GitHubProjectField,
  rowsInOrder: GitHubProjectRow[]
): ProjectGroup[] {
  const groupOrderIndex = createFieldOrderIndex(groupField)
  const buckets = new Map<
    string,
    {
      label: string
      orderHint: number
      iteration: ProjectGroup['iteration']
      rows: GitHubProjectRow[]
    }
  >()
  for (const row of rowsInOrder) {
    const { key, label, orderHint, iteration } = getFieldValueForGrouping(
      row,
      groupField,
      groupOrderIndex
    )
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = { label, orderHint, iteration, rows: [] }
      buckets.set(key, bucket)
    }
    bucket.orderHint = Math.min(bucket.orderHint, orderHint)
    bucket.rows.push(row)
  }
  const entries = Array.from(buckets.entries())
  entries.sort((a, b) => {
    if (a[0] === EMPTY_PROJECT_GROUP_KEY) {
      return 1
    }
    if (b[0] === EMPTY_PROJECT_GROUP_KEY) {
      return -1
    }
    if (groupField.kind === 'iteration' || groupField.kind === 'single-select') {
      return a[1].orderHint - b[1].orderHint
    }
    if (
      groupField.dataType === 'NUMBER' ||
      groupField.dataType === 'PARENT_ISSUE' ||
      groupField.dataType === 'SUB_ISSUES_PROGRESS'
    ) {
      return a[1].orderHint - b[1].orderHint || compareDisplayName(a[1].label, b[1].label)
    }
    return compareDisplayName(a[1].label, b[1].label)
  })
  return entries.map(([key, v]) => ({
    key,
    label: v.label,
    iteration: v.iteration,
    rows: v.rows
  }))
}

/** Orca's own Type column, which has no field on GitHub. */
export const TYPE_FIELD_DATA_TYPE = '__TYPE__'

type ProjectItemTypeNames = Readonly<Record<GitHubProjectRow['itemType'], string>>

// What the Type column shows for an item without an Issue Type.
const ITEM_TYPE_NAMES: ProjectItemTypeNames = {
  ISSUE: 'Issue',
  PULL_REQUEST: 'PR',
  DRAFT_ISSUE: 'Draft',
  REDACTED: 'Restricted'
}

function typeColumnName(row: GitHubProjectRow, itemTypeNames: ProjectItemTypeNames): string {
  return row.content.issueType?.name ?? itemTypeNames[row.itemType]
}

function compareSort(
  a: GitHubProjectRow,
  b: GitHubProjectRow,
  sort: GitHubProjectSort,
  orderIndex: FieldOrderIndex,
  itemTypeNames: ProjectItemTypeNames
): number {
  const field = sort.field
  if (field.dataType === TYPE_FIELD_DATA_TYPE) {
    const cmp = compareDisplayName(
      typeColumnName(a, itemTypeNames),
      typeColumnName(b, itemTypeNames)
    )
    return sort.direction === 'DESC' ? -cmp : cmp
  }
  const aContent = projectContentField(a.content, field.dataType)
  if (aContent !== undefined) {
    const bContent = projectContentField(b.content, field.dataType)
    const aOrder = projectContentFieldSortValue(aContent)
    const bOrder = projectContentFieldSortValue(bContent ?? null)
    if (aOrder === null || bOrder === null) {
      return aOrder === bOrder ? 0 : aOrder === null ? 1 : -1
    }
    const cmp =
      typeof aOrder === 'number' && typeof bOrder === 'number'
        ? aOrder - bOrder
        : compareDisplayName(String(aOrder), String(bOrder))
    return sort.direction === 'DESC' ? -cmp : cmp
  }
  const aValue = a.fieldValuesByFieldId[field.id]
  const bValue = b.fieldValuesByFieldId[field.id]
  // Why: return before the trailing DESC flip so empty sorts last in both directions.
  const aFilled = hasNonEmptyFieldValue(aValue)
  const bFilled = hasNonEmptyFieldValue(bValue)
  if (!aFilled || !bFilled) {
    return aFilled === bFilled ? 0 : aFilled ? -1 : 1
  }

  let cmp = 0
  if (
    field.kind === 'single-select' &&
    aValue.kind === 'single-select' &&
    bValue.kind === 'single-select'
  ) {
    cmp =
      (singleSelectOrder(orderIndex, aValue) ?? UNKNOWN_INDEX_SENTINEL) -
      (singleSelectOrder(orderIndex, bValue) ?? UNKNOWN_INDEX_SENTINEL)
  } else if (
    field.kind === 'iteration' &&
    aValue.kind === 'iteration' &&
    bValue.kind === 'iteration'
  ) {
    const aIdx = orderIndex.ids.get(aValue.iterationId) ?? -1
    const bIdx = orderIndex.ids.get(bValue.iterationId) ?? -1
    cmp =
      (aIdx === -1 ? UNKNOWN_INDEX_SENTINEL : aIdx) - (bIdx === -1 ? UNKNOWN_INDEX_SENTINEL : bIdx)
  } else if (aValue.kind === 'number' && bValue.kind === 'number') {
    cmp = aValue.number - bValue.number
  } else if (aValue.kind === 'date' && bValue.kind === 'date') {
    cmp = aValue.date.localeCompare(bValue.date)
  } else if (aValue.kind === 'text' && bValue.kind === 'text') {
    cmp = compareDisplayName(aValue.text, bValue.text)
  } else if (aValue.kind === 'users' && bValue.kind === 'users') {
    cmp = compareDisplayName(aValue.users[0]?.login, bValue.users[0]?.login)
  } else if (aValue.kind === 'labels' && bValue.kind === 'labels') {
    cmp = compareDisplayName(aValue.labels[0]?.name, bValue.labels[0]?.name)
  } else {
    // Ignore unknown sort kinds and continue tie-breaks, ending at row.position.
    return 0
  }
  return sort.direction === 'DESC' ? -cmp : cmp
}

export function sortRows(
  table: GitHubProjectTable,
  rows: GitHubProjectRow[],
  itemTypeNames: ProjectItemTypeNames = ITEM_TYPE_NAMES
): GitHubProjectRow[] {
  const sorts = table.selectedView.sortByFields.map((sort) => ({
    sort,
    orderIndex: createFieldOrderIndex(sort.field)
  }))
  const out = [...rows]
  out.sort((a, b) => {
    for (const { sort, orderIndex } of sorts) {
      const cmp = compareSort(a, b, sort, orderIndex, itemTypeNames)
      if (cmp !== 0) {
        return cmp
      }
    }
    return (a.position ?? UNKNOWN_INDEX_SENTINEL) - (b.position ?? UNKNOWN_INDEX_SENTINEL)
  })
  return out
}

export function isIterationCurrent(iteration: { startDate: string; duration: number }): boolean {
  const start = new Date(`${iteration.startDate}T00:00:00Z`).getTime()
  if (Number.isNaN(start)) {
    return false
  }
  const end = start + iteration.duration * 86_400_000
  const today = localTodayAsUtcMidnightMs()
  return today >= start && today < end
}
