import type { CatalogModel } from '../catalog-providers/agent-session-option-catalog-types'
import { hasWindowSuffix } from './model-id-label'

/** A listing row that describes a model id: its own row, else the row the listing says resolves to it.
 * Claude reports and saves the resolved id (`claude-opus-5-5`) while listing only the alias (`opus`); the
 * alias row's capabilities describe that model, but its identity (id, label, default) never transfers.
 * A row with the id's own window form wins: a plain id is not its `[1m]` row while an alias runs it. */
export function listedModelDescribing<TRow extends { id: string; resolvedModel?: string | null }>(
  rows: readonly TRow[],
  /** Ids the chat's finished listing names; absent means every row is listing evidence. */
  verifiedIds: readonly string[] | undefined,
  modelId: string
): TRow | undefined {
  const verified = (row: TRow) => !verifiedIds || verifiedIds.includes(row.id)
  const listed = rows.find((row) => row.id === modelId && verified(row))
  if (listed) {
    return listed
  }
  const windowed = hasWindowSuffix(modelId)
  let otherWindow: TRow | undefined
  for (const row of rows) {
    if (row.resolvedModel === modelId && row.id !== 'default' && verified(row)) {
      if (hasWindowSuffix(row.id) === windowed) {
        return row
      }
      otherWindow ??= row
    }
  }
  return otherWindow
}

/** Rows for matching a named id, plus each model that only a row under another id runs, keyed by its own id. */
export function withResolvedModelIds(models: readonly CatalogModel[]): CatalogModel[] {
  const listedIds = new Set(models.map((model) => model.id))
  return [
    ...models,
    ...models.flatMap((model) =>
      model.id !== 'default' && model.resolvedModel && !listedIds.has(model.resolvedModel)
        ? [{ ...model, id: model.resolvedModel, label: model.resolvedModel }]
        : []
    )
  ]
}
