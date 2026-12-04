// Resolving A2UI dynamic values ({"@path"} bindings and {"@call"} functions) against a card's data.
// Nothing here runs agent code: functions are a fixed set, and regexes are bounded before they run.

import {
  isOrcaUiObject,
  orcaUiGetAt,
  orcaUiResolvePath,
  type OrcaUiJson
} from './orca-ui-data-model'
import type { OrcaUiComponent } from './orca-ui-catalog'
import {
  ORCA_UI_EMAIL,
  formatOrcaUiCurrency,
  formatOrcaUiDate,
  formatOrcaUiNumber,
  orcaUiRegexTest
} from './orca-ui-format'
import type { OrcaUiSurface } from './orca-ui-surface'

/** Where a value is read: the data model, plus the item a list template is drawing. */
export type OrcaUiScope = { data: OrcaUiJson; base: readonly string[]; index: number | null }

export function orcaUiRootScope(surface: Pick<OrcaUiSurface, 'dataModel'>): OrcaUiScope {
  return { data: surface.dataModel, base: [], index: null }
}

const MAX_DEPTH = 32

function isCall(value: unknown): value is { '@call': string; args?: Record<string, unknown> } {
  return isOrcaUiObject(value) && typeof value['@call'] === 'string'
}

function isBinding(value: unknown): value is { '@path': string } {
  return isOrcaUiObject(value) && typeof value['@path'] === 'string'
}

/** The path a binding writes to, when the value is a binding. Inputs write their edits there. */
export function orcaUiBindingPath(value: unknown, scope: OrcaUiScope): string[] | null {
  return isBinding(value) ? orcaUiResolvePath(scope.base, value['@path']) : null
}

export function resolveOrcaUiValue(value: unknown, scope: OrcaUiScope, depth = 0): unknown {
  if (depth > MAX_DEPTH) {
    return undefined
  }
  if (isBinding(value)) {
    const segments = orcaUiResolvePath(scope.base, value['@path'])
    return segments ? orcaUiGetAt(scope.data, segments) : undefined
  }
  if (isCall(value)) {
    return callFunction(value['@call'], value.args ?? {}, scope, depth + 1)
  }
  return value
}

export function orcaUiText(value: unknown): string {
  if (value === undefined || value === null) {
    return ''
  }
  if (typeof value === 'string') {
    return value
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return JSON.stringify(value)
}

export function resolveOrcaUiString(value: unknown, scope: OrcaUiScope): string {
  return orcaUiText(resolveOrcaUiValue(value, scope))
}

export function resolveOrcaUiNumber(value: unknown, scope: OrcaUiScope): number | null {
  const resolved = resolveOrcaUiValue(value, scope)
  const number =
    typeof resolved === 'string' && resolved.trim() !== '' ? Number(resolved) : resolved
  return typeof number === 'number' && Number.isFinite(number) ? number : null
}

/** A boolean, with a validation result reading as its `valid`. */
export function resolveOrcaUiBoolean(value: unknown, scope: OrcaUiScope): boolean {
  const resolved = resolveOrcaUiValue(value, scope)
  if (isOrcaUiObject(resolved) && typeof resolved.valid === 'boolean') {
    return resolved.valid
  }
  return resolved === true
}

export function resolveOrcaUiStringList(value: unknown, scope: OrcaUiScope): string[] {
  const resolved = resolveOrcaUiValue(value, scope)
  if (Array.isArray(resolved)) {
    return resolved.map(orcaUiText)
  }
  return typeof resolved === 'string' && resolved.length > 0 ? [resolved] : []
}

/** Failed checks' messages, for an input to show and a button to be held back by. */
export function orcaUiFailedChecks(component: OrcaUiComponent, scope: OrcaUiScope): string[] {
  const checks = Array.isArray(component['@checks']) ? component['@checks'] : []
  const failed: string[] = []
  for (const check of checks) {
    if (!isOrcaUiObject(check)) {
      continue
    }
    const result = resolveOrcaUiValue(check.condition, scope)
    const valid = isOrcaUiObject(result) ? result.valid !== false : result !== false
    if (!valid) {
      const fromResult =
        isOrcaUiObject(result) && typeof result.message === 'string' ? result.message : null
      failed.push(
        typeof check.message === 'string' ? check.message : (fromResult ?? 'Check this value')
      )
    }
  }
  return failed
}

type ValidationResult = { valid: boolean; message?: string }
const ok: ValidationResult = { valid: true }

function isEmpty(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === '' ||
    (Array.isArray(value) && value.length === 0) ||
    (isOrcaUiObject(value) && Object.keys(value).length === 0)
  )
}

function callFunction(name: string, rawArgs: unknown, scope: OrcaUiScope, depth: number): unknown {
  const args = isOrcaUiObject(rawArgs) ? rawArgs : {}
  const arg = (key: string): unknown => resolveOrcaUiValue(args[key], scope, depth)
  const number = (key: string): number | null => {
    const value = arg(key)
    return typeof value === 'number' && Number.isFinite(value) ? value : null
  }
  switch (name) {
    case 'required':
      return isEmpty(arg('value')) ? { valid: false, message: 'Required' } : ok
    case 'regex': {
      const pattern = typeof args.pattern === 'string' ? args.pattern : ''
      const matched = orcaUiRegexTest(pattern, orcaUiText(arg('value')))
      return matched === false ? { valid: false, message: "Doesn't match the expected format" } : ok
    }
    case 'length': {
      const length = [...orcaUiText(arg('value'))].length
      const min = number('min')
      const max = number('max')
      if (min !== null && length < min) {
        return { valid: false, message: `At least ${min} characters` }
      }
      return max !== null && length > max
        ? { valid: false, message: `At most ${max} characters` }
        : ok
    }
    case 'numeric': {
      const raw = arg('value')
      const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return { valid: false, message: 'Must be a number' }
      }
      const min = number('min')
      const max = number('max')
      if (min !== null && value < min) {
        return { valid: false, message: `At least ${min}` }
      }
      return max !== null && value > max ? { valid: false, message: `At most ${max}` } : ok
    }
    case 'email':
      return ORCA_UI_EMAIL.test(orcaUiText(arg('value')))
        ? ok
        : { valid: false, message: 'Enter an email address' }
    case 'formatString':
      return formatOrcaUiString(orcaUiText(arg('value')), scope, depth)
    case 'formatNumber':
      return formatOrcaUiNumber(number('value'), number('decimals'), arg('grouping') !== false)
    case 'formatCurrency':
      return formatOrcaUiCurrency(
        number('value'),
        orcaUiText(arg('currency')),
        number('decimals'),
        arg('grouping') !== false
      )
    case 'formatDate':
      return formatOrcaUiDate(arg('value'), orcaUiText(arg('format')))
    case 'pluralize': {
      const value = number('value') ?? 0
      const category = new Intl.PluralRules().select(value)
      const chosen = value === 0 && args.zero !== undefined ? arg('zero') : arg(category)
      return orcaUiText(chosen ?? arg('other'))
    }
    case 'and':
      return Array.isArray(args.values) && args.values.every((v) => resolveOrcaUiBoolean(v, scope))
    case 'or':
      return Array.isArray(args.values) && args.values.some((v) => resolveOrcaUiBoolean(v, scope))
    case 'not':
      return !resolveOrcaUiBoolean(args.value, scope)
    case '@index':
      return scope.index === null ? undefined : scope.index + (number('offset') ?? 0)
    default:
      // openUrl only runs on a click (see the action), never while drawing.
      return undefined
  }
}

/**
 * formatString's `${…}` expressions: a path (`${/a/b}`, `${item}`) or a named-argument call
 * (`${formatNumber(value:${/n}, decimals:2)}`). `\${` writes a literal `${`.
 */
export function formatOrcaUiString(template: string, scope: OrcaUiScope, depth = 0): string {
  let out = ''
  let index = 0
  while (index < template.length) {
    if (template.startsWith('\\${', index)) {
      out += '${'
      index += 3
      continue
    }
    if (template.startsWith('${', index)) {
      const end = matchingBrace(template, index + 2)
      if (end === -1) {
        out += template.slice(index)
        break
      }
      out += orcaUiText(evaluateExpression(template.slice(index + 2, end).trim(), scope, depth))
      index = end + 1
      continue
    }
    out += template[index]
    index += 1
  }
  return out
}

function matchingBrace(text: string, from: number): number {
  let depth = 0
  let quoted = false
  for (let index = from; index < text.length; index += 1) {
    const char = text[index]
    if (char === "'") {
      quoted = !quoted
    } else if (!quoted && char === '{') {
      depth += 1
    } else if (!quoted && char === '}') {
      if (depth === 0) {
        return index
      }
      depth -= 1
    }
  }
  return -1
}

function evaluateExpression(expression: string, scope: OrcaUiScope, depth: number): unknown {
  if (depth > MAX_DEPTH) {
    return undefined
  }
  const call = /^([@A-Za-z_][A-Za-z0-9_]*)\((.*)\)$/s.exec(expression)
  if (call) {
    const args: Record<string, unknown> = {}
    for (const piece of splitArgs(call[2])) {
      const colon = piece.indexOf(':')
      if (colon > 0) {
        args[piece.slice(0, colon).trim()] = literalArg(piece.slice(colon + 1).trim(), scope, depth)
      }
    }
    return callFunction(call[1], args, scope, depth + 1)
  }
  return resolveOrcaUiValue({ '@path': expression }, scope, depth)
}

function literalArg(raw: string, scope: OrcaUiScope, depth: number): unknown {
  if (raw.startsWith('${') && raw.endsWith('}')) {
    return evaluateExpression(raw.slice(2, -1).trim(), scope, depth + 1)
  }
  if (raw.startsWith("'") && raw.endsWith("'")) {
    return raw.slice(1, -1)
  }
  if (raw === 'true' || raw === 'false') {
    return raw === 'true'
  }
  const number = Number(raw)
  return raw !== '' && Number.isFinite(number) ? number : raw
}

function splitArgs(text: string): string[] {
  const pieces: string[] = []
  let depth = 0
  let quoted = false
  let start = 0
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === "'") {
      quoted = !quoted
    } else if (!quoted && (char === '{' || char === '(')) {
      depth += 1
    } else if (!quoted && (char === '}' || char === ')')) {
      depth -= 1
    } else if (!quoted && depth === 0 && char === ',') {
      pieces.push(text.slice(start, index))
      start = index + 1
    }
  }
  pieces.push(text.slice(start))
  return pieces.filter((piece) => piece.trim().length > 0)
}
