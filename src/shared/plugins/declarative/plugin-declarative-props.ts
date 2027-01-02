import type { z } from 'zod'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import {
  PLUGIN_DECLARATIVE_CATALOG,
  PLUGIN_DECLARATIVE_ICON_SET,
  type PluginDeclarativeComponentName
} from './plugin-declarative-catalog'

function describeValidationIssue(issue: z.core.$ZodIssue): string {
  if (issue.code === 'too_big' && issue.origin === 'array') {
    return `more than ${issue.maximum} items`
  }
  if (issue.code === 'too_small' && issue.origin === 'array') {
    return `fewer than ${issue.minimum} items`
  }
  if (issue.code === 'invalid_type') {
    return `expected ${issue.expected}`
  }
  if (issue.code === 'too_big' && issue.origin === 'string') {
    return `more than ${issue.maximum} characters`
  }
  if (issue.code === 'too_small' && issue.origin === 'string') {
    return `fewer than ${issue.minimum} characters`
  }
  if (issue.code !== 'custom') {
    return 'invalid value'
  }
  const message = issue.message
  if (/^items nest deeper than \d+$/.test(message) || /^more than \d+ items$/.test(message)) {
    return message
  }
  if (message.startsWith('duplicate item key ')) {
    return 'duplicate item key'
  }
  if (message.startsWith('column keys must be unique')) {
    return 'column keys must be unique'
  }
  if (message.startsWith('row keys must be unique')) {
    return 'row keys must be unique'
  }
  if (message === 'each item needs a key and a label') {
    return message
  }
  return 'invalid value'
}

/** Invalid optional props are dropped; an invalid required prop explains the placeholder. */
export function readPluginDeclarativeProps(
  type: PluginDeclarativeComponentName,
  raw: Record<string, unknown>,
  warn: (message: string) => void
): { ok: true; props: Record<string, unknown> } | { ok: false; reason: string } {
  const shape: Record<string, z.ZodType> = PLUGIN_DECLARATIVE_CATALOG[type].props.shape
  const props: Record<string, unknown> = {}
  const invalid = new Map<string, string>()
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) {
      continue
    }
    if (!Object.hasOwn(shape, name)) {
      warn(`${type}: ignored unknown prop "${sliceAtCodeUnitLimit(name, 64)}"`)
      continue
    }
    const parsed = shape[name].safeParse(value)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      const detail = issue === undefined ? 'invalid value' : describeValidationIssue(issue)
      const reason = sliceAtCodeUnitLimit(detail, 256)
      invalid.set(name, reason)
      warn(`${type}: ignored invalid ${name}: ${reason}`)
      continue
    }
    props[name] = parsed.data
  }
  for (const [name, schema] of Object.entries(shape)) {
    if (!Object.hasOwn(props, name) && !schema.safeParse(undefined).success) {
      const detail = invalid.get(name)
      const reason = detail === undefined ? `missing required ${name}` : `${name}: ${detail}`
      warn(`${type}: ${reason}; showing a placeholder`)
      return { ok: false, reason }
    }
  }
  if (typeof props.icon === 'string' && !PLUGIN_DECLARATIVE_ICON_SET.has(props.icon)) {
    warn(`${type}: unknown icon "${props.icon}"; showing a fallback glyph`)
  }
  return { ok: true, props }
}
