// A component's children: fixed ids, or one template component per item of a data list.

import { isOrcaUiObject, orcaUiGetAt, orcaUiResolvePath } from './orca-ui-data-model'
import type { OrcaUiScope } from './orca-ui-resolve'

/** A list's children: fixed ids, or one template component per item of a data list. */
export function orcaUiChildren(
  children: unknown,
  scope: OrcaUiScope,
  maxItems = 200
): { id: string; scope: OrcaUiScope; key: string }[] {
  if (Array.isArray(children)) {
    return children
      .filter((id): id is string => typeof id === 'string')
      .map((id) => ({ id, scope, key: id }))
  }
  if (!isOrcaUiObject(children) || typeof children.componentId !== 'string') {
    return []
  }
  const segments =
    typeof children.path === 'string' ? orcaUiResolvePath(scope.base, children.path) : null
  const items = segments ? orcaUiGetAt(scope.data, segments) : undefined
  if (!segments || !Array.isArray(items)) {
    return []
  }
  const componentId = children.componentId
  return items.slice(0, maxItems).map((_, index) => ({
    id: componentId,
    scope: { data: scope.data, base: [...segments, String(index)], index },
    key: `${componentId}:${index}`
  }))
}
