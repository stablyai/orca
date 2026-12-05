// What each catalog component shows, resolved against its scope, so desktop and the phone draw the
// same values with their own primitives.

import type { OrcaUiComponent } from './orca-ui-catalog'
import { isOrcaUiObject, orcaUiGetAt, orcaUiResolvePath } from './orca-ui-data-model'
import {
  orcaUiText,
  resolveOrcaUiBoolean,
  resolveOrcaUiNumber,
  resolveOrcaUiString,
  resolveOrcaUiStringList,
  resolveOrcaUiValue,
  type OrcaUiScope
} from './orca-ui-resolve'

/** A component's accessible name: its @accessibility label, its own label, or its Text child's text. */
export function orcaUiLabel(
  component: OrcaUiComponent,
  scope: OrcaUiScope,
  components?: ReadonlyMap<string, OrcaUiComponent>
): string {
  const accessibility = component['@accessibility']
  if (isOrcaUiObject(accessibility) && accessibility.label !== undefined) {
    return resolveOrcaUiString(accessibility.label, scope)
  }
  if (component.label !== undefined) {
    return resolveOrcaUiString(component.label, scope)
  }
  const child = typeof component.child === 'string' ? components?.get(component.child) : undefined
  return child?.component === 'Text' ? resolveOrcaUiString(child.text, scope) : ''
}

/** The wrapper a component's @accessibility and weight ask for; null when it draws bare. */
export function orcaUiAccessibility(
  component: OrcaUiComponent,
  scope: OrcaUiScope
): {
  label: string | undefined
  description: string | undefined
  hidden: boolean
  live: 'polite' | 'assertive' | undefined
  weight: number | null
} | null {
  const a11y = isOrcaUiObject(component['@accessibility']) ? component['@accessibility'] : null
  const weight =
    typeof component.weight === 'number' && component.weight > 0 ? component.weight : null
  if (!a11y && weight === null) {
    return null
  }
  const optional = (value: unknown): string | undefined =>
    value === undefined ? undefined : resolveOrcaUiString(value, scope)
  return {
    label: optional(a11y?.label),
    description: optional(a11y?.description),
    hidden: a11y?.hidden !== undefined && resolveOrcaUiBoolean(a11y.hidden, scope),
    live: a11y?.live === 'polite' || a11y?.live === 'assertive' ? a11y.live : undefined,
    weight
  }
}

export function orcaUiTabs(
  component: OrcaUiComponent,
  scope: OrcaUiScope
): { title: string; child: string }[] {
  return (Array.isArray(component.tabs) ? component.tabs : []).flatMap((tab) =>
    isOrcaUiObject(tab) && typeof tab.child === 'string'
      ? [{ title: resolveOrcaUiString(tab.title, scope), child: tab.child }]
      : []
  )
}

/** A ChoicePicker's options (narrowed by `filter` when filterable) and the selection a pick makes. */
export function orcaUiChoice(component: OrcaUiComponent, scope: OrcaUiScope, filter: string) {
  const selected = resolveOrcaUiStringList(component.value, scope)
  const picked: ReadonlySet<string> = new Set(selected)
  const multiple = component.variant === 'multipleSelection'
  const needle = component.filterable === true ? filter.toLowerCase() : ''
  const options = (Array.isArray(component.options) ? component.options : []).flatMap((option) =>
    isOrcaUiObject(option) && typeof option.value === 'string'
      ? [{ value: option.value, label: resolveOrcaUiString(option.label, scope) }]
      : []
  )
  return {
    label: resolveOrcaUiString(component.label, scope),
    multiple,
    picked,
    selected,
    options: needle ? options.filter((o) => o.label.toLowerCase().includes(needle)) : options,
    toggle: (value: string): string[] =>
      !multiple
        ? [value]
        : picked.has(value)
          ? selected.filter((v) => v !== value)
          : [...selected, value]
  }
}

export function orcaUiSlider(component: OrcaUiComponent, scope: OrcaUiScope) {
  const min = typeof component.min === 'number' ? component.min : 0
  const max = typeof component.max === 'number' && component.max > min ? component.max : min + 1
  const steps = typeof component.steps === 'number' && component.steps >= 1 ? component.steps : null
  return {
    label: resolveOrcaUiString(component.label, scope),
    min,
    max,
    step: steps ? (max - min) / steps : max - min <= 100 ? 1 : (max - min) / 100,
    value: Math.min(max, Math.max(min, resolveOrcaUiNumber(component.value, scope) ?? min))
  }
}

/** A TextField's typed text as its binding stores it: a number for a number field. */
export function orcaUiTypedValue(component: OrcaUiComponent, text: string): string | number {
  return component.variant === 'number' && text !== '' && Number.isFinite(Number(text))
    ? Number(text)
    : text
}

/** An Icon's catalog name or its own SVG path; null when it names neither. */
export function orcaUiIcon(
  component: OrcaUiComponent,
  scope: OrcaUiScope
): { name: string } | { svgPath: string } | null {
  const name =
    isOrcaUiObject(component.name) && '@path' in component.name
      ? resolveOrcaUiValue(component.name, scope)
      : component.name
  if (isOrcaUiObject(name) && name.svgPath !== undefined) {
    return { svgPath: resolveOrcaUiString(name.svgPath, scope) }
  }
  return typeof name === 'string' ? { name } : null
}

export type OrcaUiInlinePart =
  | { kind: 'text' | 'strong' | 'em' | 'code'; text: string }
  | { kind: 'link'; text: string; href: string }

const INLINE_MARKDOWN_MAX_LENGTH = 4000
// Why: bounded spans (and a length cap above) keep agent text that never closes a marker linear, not quadratic.
const INLINE =
  /(\*\*[^*]{1,500}\*\*|\*[^*\s][^*]{0,500}\*|_[^_\s][^_]{0,500}_|`[^`]{1,500}`|\[[^\]]{1,500}\]\(https?:\/\/[^)\s]{1,2000}\))/g

/** A2UI Text's "simple Markdown": bold, italics, code and http(s) links; never HTML. */
export function orcaUiInlineMarkdown(text: string): OrcaUiInlinePart[] {
  if (text.length > INLINE_MARKDOWN_MAX_LENGTH) {
    return [{ kind: 'text', text }]
  }
  return text.split(INLINE).map((part, index): OrcaUiInlinePart => {
    if (index % 2 === 0) {
      return { kind: 'text', text: part }
    }
    if (part.startsWith('**')) {
      return { kind: 'strong', text: part.slice(2, -2) }
    }
    if (part.startsWith('`')) {
      return { kind: 'code', text: part.slice(1, -1) }
    }
    if (part.startsWith('[')) {
      const split = part.indexOf('](')
      return { kind: 'link', text: part.slice(1, split), href: part.slice(split + 2, -1) }
    }
    return { kind: 'em', text: part.slice(1, -1) }
  })
}

export function orcaUiKeyValues(
  component: OrcaUiComponent,
  scope: OrcaUiScope
): { label: string; value: string }[] {
  const items = resolveOrcaUiValue(component.items, scope)
  return (Array.isArray(items) ? items.filter(isOrcaUiObject) : []).map((row) => ({
    label: resolveOrcaUiString(row.label, scope),
    value: orcaUiText(resolveOrcaUiValue(row.value, scope))
  }))
}

const MAX_TABLE_ROWS = 200
const MAX_TABLE_COLUMNS = 24

export function orcaUiTable(component: OrcaUiComponent, scope: OrcaUiScope) {
  const columns = (Array.isArray(component.columns) ? component.columns : [])
    .filter(isOrcaUiObject)
    .slice(0, MAX_TABLE_COLUMNS)
    .map((column) => ({
      key: String(column.key),
      label: resolveOrcaUiString(column.label, scope),
      end: column.align === 'end'
    }))
  const value = resolveOrcaUiValue(component.rows, scope)
  const rows = (Array.isArray(value) ? value : []).filter(isOrcaUiObject).slice(0, MAX_TABLE_ROWS)
  return {
    caption: resolveOrcaUiString(component.caption, scope),
    columns,
    rows: rows.map((row) => columns.map((column) => orcaUiText(row[column.key])))
  }
}

/** Whether a container lays its children out in a row. */
export function orcaUiIsRow(component: OrcaUiComponent): boolean {
  return (
    component.component === 'Row' ||
    (component.component === 'List' && component.direction === 'horizontal')
  )
}

/** A container's children: fixed ids, or one template component per item of a data list. */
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
