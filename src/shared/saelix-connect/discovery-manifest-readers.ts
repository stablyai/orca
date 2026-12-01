import {
  addFailure,
  manifestPath,
  type DiscoveryFailureCode,
  type DiscoveryValidationContext
} from './discovery-manifest-failures'
import { isJsonObject, type JsonObject } from './discovery-json-value'

export type MemberRule = {
  /** Defaults to `invalid`, which is right for a nested required member. */
  missing?: DiscoveryFailureCode
  invalid: DiscoveryFailureCode
}

export type StringConstraints = {
  minLength?: number
  maxLength?: number
  pattern?: RegExp
}

export type IntegerConstraints = {
  minimum?: number
  maximum?: number
}

export type ArrayConstraints = {
  minItems?: number
  maxItems?: number
}

function missingFailure(
  parent: JsonObject,
  member: string,
  parentPath: string,
  rule: MemberRule,
  context: DiscoveryValidationContext
): boolean {
  if (Object.hasOwn(parent, member)) {
    return false
  }
  addFailure(
    context,
    rule.missing ?? rule.invalid,
    manifestPath(parentPath, member),
    'is a required member'
  )
  return true
}

export function readObject(
  parent: JsonObject,
  member: string,
  parentPath: string,
  rule: MemberRule,
  context: DiscoveryValidationContext
): JsonObject | undefined {
  if (missingFailure(parent, member, parentPath, rule, context)) {
    return undefined
  }
  const value = parent[member]
  if (!isJsonObject(value)) {
    addFailure(context, rule.invalid, manifestPath(parentPath, member), 'must be an object')
    return undefined
  }
  return value
}

export function readOptionalObject(
  parent: JsonObject,
  member: string,
  parentPath: string,
  rule: MemberRule,
  context: DiscoveryValidationContext
): JsonObject | undefined {
  if (!Object.hasOwn(parent, member)) {
    return undefined
  }
  return readObject(parent, member, parentPath, rule, context)
}

export function readString(
  parent: JsonObject,
  member: string,
  parentPath: string,
  rule: MemberRule,
  context: DiscoveryValidationContext,
  constraints: StringConstraints = {}
): string | undefined {
  if (missingFailure(parent, member, parentPath, rule, context)) {
    return undefined
  }
  const path = manifestPath(parentPath, member)
  const value = parent[member]
  if (typeof value !== 'string') {
    addFailure(context, rule.invalid, path, 'must be a string')
    return undefined
  }
  if (constraints.minLength !== undefined && value.length < constraints.minLength) {
    addFailure(context, rule.invalid, path, `must be at least ${constraints.minLength} characters`)
    return undefined
  }
  if (constraints.maxLength !== undefined && value.length > constraints.maxLength) {
    addFailure(context, rule.invalid, path, `must be at most ${constraints.maxLength} characters`)
    return undefined
  }
  if (constraints.pattern !== undefined && !constraints.pattern.test(value)) {
    addFailure(context, rule.invalid, path, 'has an invalid format')
    return undefined
  }
  return value
}

export function readOptionalString(
  parent: JsonObject,
  member: string,
  parentPath: string,
  rule: MemberRule,
  context: DiscoveryValidationContext,
  constraints: StringConstraints = {}
): string | undefined {
  if (!Object.hasOwn(parent, member)) {
    return undefined
  }
  return readString(parent, member, parentPath, rule, context, constraints)
}

export function readInteger(
  parent: JsonObject,
  member: string,
  parentPath: string,
  rule: MemberRule,
  context: DiscoveryValidationContext,
  constraints: IntegerConstraints = {}
): number | undefined {
  if (missingFailure(parent, member, parentPath, rule, context)) {
    return undefined
  }
  const path = manifestPath(parentPath, member)
  const value = parent[member]
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    addFailure(context, rule.invalid, path, 'must be an integer')
    return undefined
  }
  if (constraints.minimum !== undefined && value < constraints.minimum) {
    addFailure(context, rule.invalid, path, `must be at least ${constraints.minimum}`)
    return undefined
  }
  if (constraints.maximum !== undefined && value > constraints.maximum) {
    addFailure(context, rule.invalid, path, `must be at most ${constraints.maximum}`)
    return undefined
  }
  return value
}

export function readBoolean(
  parent: JsonObject,
  member: string,
  parentPath: string,
  rule: MemberRule,
  context: DiscoveryValidationContext
): boolean | undefined {
  if (missingFailure(parent, member, parentPath, rule, context)) {
    return undefined
  }
  const value = parent[member]
  if (typeof value !== 'boolean') {
    addFailure(context, rule.invalid, manifestPath(parentPath, member), 'must be a boolean')
    return undefined
  }
  return value
}

export function readOptionalBoolean(
  parent: JsonObject,
  member: string,
  parentPath: string,
  rule: MemberRule,
  context: DiscoveryValidationContext
): boolean | undefined {
  if (!Object.hasOwn(parent, member)) {
    return undefined
  }
  return readBoolean(parent, member, parentPath, rule, context)
}

export function readTrue(
  parent: JsonObject,
  member: string,
  parentPath: string,
  rule: MemberRule,
  context: DiscoveryValidationContext
): true | undefined {
  const value = readBoolean(parent, member, parentPath, rule, context)
  if (value === undefined) {
    return undefined
  }
  if (!value) {
    addFailure(context, rule.invalid, manifestPath(parentPath, member), 'must be true')
    return undefined
  }
  return true
}

export function readArray<T>(
  parent: JsonObject,
  member: string,
  parentPath: string,
  rule: MemberRule,
  context: DiscoveryValidationContext,
  readItem: (value: unknown, itemPath: string) => T | undefined,
  constraints: ArrayConstraints = {}
): T[] | undefined {
  if (missingFailure(parent, member, parentPath, rule, context)) {
    return undefined
  }
  const path = manifestPath(parentPath, member)
  const value = parent[member]
  if (!Array.isArray(value)) {
    addFailure(context, rule.invalid, path, 'must be an array')
    return undefined
  }
  if (constraints.minItems !== undefined && value.length < constraints.minItems) {
    addFailure(context, rule.invalid, path, `must have at least ${constraints.minItems} items`)
    return undefined
  }
  if (constraints.maxItems !== undefined && value.length > constraints.maxItems) {
    addFailure(context, rule.invalid, path, `must have at most ${constraints.maxItems} items`)
    return undefined
  }
  const items: T[] = []
  let complete = true
  for (const [index, item] of value.entries()) {
    const parsed = readItem(item, manifestPath(path, String(index)))
    if (parsed === undefined) {
      complete = false
    } else {
      items.push(parsed)
    }
  }
  return complete ? items : undefined
}

export function readOptionalArray<T>(
  parent: JsonObject,
  member: string,
  parentPath: string,
  rule: MemberRule,
  context: DiscoveryValidationContext,
  readItem: (value: unknown, itemPath: string) => T | undefined,
  constraints: ArrayConstraints = {}
): T[] | undefined {
  if (!Object.hasOwn(parent, member)) {
    return undefined
  }
  return readArray(parent, member, parentPath, rule, context, readItem, constraints)
}

export function expectConstString(
  parent: JsonObject,
  member: string,
  parentPath: string,
  expected: string,
  code: DiscoveryFailureCode,
  context: DiscoveryValidationContext
): void {
  const value = parent[member]
  if (value !== expected) {
    addFailure(context, code, manifestPath(parentPath, member), `must be "${expected}"`)
  }
}

export function rejectUnknownMembers(
  value: JsonObject,
  allowed: readonly string[],
  path: string,
  context: DiscoveryValidationContext
): void {
  for (const member of Object.keys(value)) {
    if (!allowed.includes(member)) {
      addFailure(
        context,
        'manifest_unknown_member',
        manifestPath(path, member),
        'is not a member of this object'
      )
    }
  }
}
