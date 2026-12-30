import { DEFAULT_JSON_MAX_DEPTH, type JsonToken } from './streaming-json-tokens'

function setPlainObjectProperty(
  target: Record<string, unknown>,
  key: string,
  value: unknown
): void {
  if (key === '__proto__') {
    // Match JSON.parse: define as an own data property instead of invoking the inherited prototype setter.
    Object.defineProperty(target, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true
    })
    return
  }
  target[key] = value
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Monomorphic typed replacement for stream-json's Assembler with static token dispatch. */
export class JsonAssembler<T = unknown> {
  private readonly containers: (unknown[] | Record<string, unknown>)[] = []
  private readonly keys: (string | null)[] = []
  private currentContainer: unknown[] | Record<string, unknown> | null = null
  private currentValue: unknown = null
  public key: string | null = null
  public done = true

  get current(): T | null {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: caller-supplied T matches the parsed JSON root value.
    return this.currentValue as T | null
  }

  consume(token: JsonToken): this {
    switch (token.name) {
      case 'keyValue':
        this.key = token.value
        break
      case 'stringValue':
        this.saveValue(token.value)
        break
      case 'numberValue':
        this.saveValue(Number.parseFloat(token.value))
        break
      case 'trueValue':
        this.saveValue(true)
        break
      case 'falseValue':
        this.saveValue(false)
        break
      case 'nullValue':
        this.saveValue(null)
        break
      case 'startObject':
        this.startContainer(false)
        break
      case 'startArray':
        this.startContainer(true)
        break
      case 'endObject':
      case 'endArray':
        this.endContainer()
        break
      default:
        break
    }
    return this
  }

  private startContainer(isArray: boolean): void {
    if (this.done) {
      this.done = false
    } else if (this.currentContainer !== null) {
      this.containers.push(this.currentContainer)
      this.keys.push(this.key)
    }
    const next: unknown[] | Record<string, unknown> = isArray ? [] : {}
    this.currentContainer = next
    this.currentValue = next
    this.key = null
  }

  private endContainer(): void {
    if (this.containers.length > 0) {
      const value = this.currentValue
      const parent = this.containers.pop() ?? null
      this.currentContainer = parent
      this.currentValue = parent
      this.key = this.keys.pop() ?? null
      this.saveValue(value)
    } else {
      this.currentContainer = null
      this.done = true
    }
  }

  private saveValue(value: unknown): void {
    if (this.done) {
      this.currentValue = value
      return
    }
    const target = this.currentContainer
    if (Array.isArray(target)) {
      target.push(value)
      return
    }
    if (target !== null) {
      setPlainObjectProperty(target, this.key ?? '', value)
    }
    this.key = null
  }
}

export type FlexObjectRule<T = unknown> = {
  filter: (path: readonly (string | number)[]) => boolean
  create: (path: readonly (string | number)[]) => T
  add: (target: T, key: string, value: unknown) => void
  finalize?: (target: T) => unknown
}

export type FlexArrayRule<T = unknown> = {
  filter: (path: readonly (string | number)[]) => boolean
  create: (path: readonly (string | number)[]) => T
  add: (target: T, value: unknown) => void
  finalize?: (target: T) => unknown
}

class NormalizedObjectRule {
  constructor(
    readonly filter: (path: readonly (string | number)[]) => boolean,
    readonly create: (path: readonly (string | number)[]) => unknown,
    readonly add: (target: unknown, key: string, value: unknown) => void,
    readonly finalize: ((target: unknown) => unknown) | null
  ) {}
}

class NormalizedArrayRule {
  constructor(
    readonly filter: (path: readonly (string | number)[]) => boolean,
    readonly create: (path: readonly (string | number)[]) => unknown,
    readonly add: (target: unknown, value: unknown) => void,
    readonly finalize: ((target: unknown) => unknown) | null
  ) {}
}

export function objectRule<T>(rule: FlexObjectRule<T>): FlexObjectRule<unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FlexJsonAssembler passes the target returned by create() only to the same rule's add()/finalize().
  return rule as FlexObjectRule<unknown>
}

export function arrayRule<T>(rule: FlexArrayRule<T>): FlexArrayRule<unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FlexJsonAssembler passes the target returned by create() only to the same rule's add()/finalize().
  return rule as FlexArrayRule<unknown>
}

export type FlexJsonAssemblerOptions = {
  objectRules?: readonly FlexObjectRule<unknown>[]
  arrayRules?: readonly FlexArrayRule<unknown>[]
  maxDepth?: number
}

/** Monomorphic typed replacement for stream-json's FlexAssembler with parallel stacks and zero-copy path reads. */
export class FlexJsonAssembler<T = unknown> {
  private readonly containers: unknown[] = []
  private readonly rules: (NormalizedObjectRule | NormalizedArrayRule | null)[] = []
  private readonly isArrayStack: boolean[] = []
  private readonly arrayIndexStack: number[] = []
  private readonly keyStack: (string | number)[] = []
  private readonly objectRules: NormalizedObjectRule[] | null
  private readonly arrayRules: NormalizedArrayRule[] | null
  private readonly maxDepth: number
  private readonly hasRules: boolean

  private currentValue: unknown = null
  public key: string | null = null
  public isArray = false
  public arrayIndex = -1
  public done = true
  private rule: NormalizedObjectRule | NormalizedArrayRule | null = null

  constructor(options?: FlexJsonAssemblerOptions) {
    if (options?.objectRules && options.objectRules.length > 0) {
      const normalized: NormalizedObjectRule[] = []
      for (const r of options.objectRules) {
        normalized.push(new NormalizedObjectRule(r.filter, r.create, r.add, r.finalize ?? null))
      }
      this.objectRules = normalized
    } else {
      this.objectRules = null
    }
    if (options?.arrayRules && options.arrayRules.length > 0) {
      const normalized: NormalizedArrayRule[] = []
      for (const r of options.arrayRules) {
        normalized.push(new NormalizedArrayRule(r.filter, r.create, r.add, r.finalize ?? null))
      }
      this.arrayRules = normalized
    } else {
      this.arrayRules = null
    }
    this.hasRules = this.objectRules !== null || this.arrayRules !== null
    this.maxDepth = options?.maxDepth ?? DEFAULT_JSON_MAX_DEPTH
  }

  get current(): T | null {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: caller-supplied T matches the assembled JSON root value.
    return this.currentValue as T | null
  }

  get depth(): number {
    return this.containers.length + (this.done ? 0 : 1)
  }

  /** Live read-only path stack (avoids copying the stack on every scalar check). */
  get path(): readonly (string | number)[] {
    return this.keyStack
  }

  consume(token: JsonToken): this {
    switch (token.name) {
      case 'keyValue':
        this.key = token.value
        break
      case 'stringValue':
        this.saveValue(token.value)
        break
      case 'numberValue':
        this.saveValue(Number.parseFloat(token.value))
        break
      case 'trueValue':
        this.saveValue(true)
        break
      case 'falseValue':
        this.saveValue(false)
        break
      case 'nullValue':
        this.saveValue(null)
        break
      case 'startObject':
        this.startObject()
        break
      case 'startArray':
        this.startArray()
        break
      case 'endObject':
      case 'endArray':
        this.endContainer()
        break
      default:
        break
    }
    return this
  }

  private pushState(): void {
    this.containers.push(this.currentValue)
    this.rules.push(this.rule)
    this.isArrayStack.push(this.isArray)
    if (this.isArray) {
      const nextIndex = this.arrayIndex + 1
      this.arrayIndex = nextIndex
      this.arrayIndexStack.push(nextIndex)
      this.keyStack.push(nextIndex)
    } else {
      this.arrayIndexStack.push(this.arrayIndex)
      this.keyStack.push(this.key ?? '')
    }
    if (this.hasRules && this.keyStack.length > this.maxDepth) {
      throw new RangeError(`flexAssembler: JSON nesting depth exceeds maxDepth (${this.maxDepth})`)
    }
  }

  private matchObjectRule(): NormalizedObjectRule | null {
    const rules = this.objectRules
    if (!rules) {
      return null
    }
    for (let i = 0; i < rules.length; i++) {
      if (rules[i].filter(this.keyStack)) {
        return rules[i]
      }
    }
    return null
  }

  private matchArrayRule(): NormalizedArrayRule | null {
    const rules = this.arrayRules
    if (!rules) {
      return null
    }
    for (let i = 0; i < rules.length; i++) {
      if (rules[i].filter(this.keyStack)) {
        return rules[i]
      }
    }
    return null
  }

  private startObject(): void {
    if (this.done) {
      this.done = false
    } else {
      this.pushState()
    }
    const matched = this.matchObjectRule()
    this.rule = matched
    this.isArray = false
    this.arrayIndex = -1
    this.currentValue = matched ? matched.create(this.keyStack) : {}
    this.key = null
  }

  private startArray(): void {
    if (this.done) {
      this.done = false
    } else {
      this.pushState()
    }
    const matched = this.matchArrayRule()
    this.rule = matched
    this.isArray = true
    this.arrayIndex = -1
    this.currentValue = matched ? matched.create(this.keyStack) : []
    this.key = null
  }

  private endContainer(): void {
    if (this.rule?.finalize) {
      this.currentValue = this.rule.finalize(this.currentValue)
    }
    if (this.containers.length > 0) {
      const value = this.currentValue
      const poppedKey = this.keyStack.pop()
      this.currentValue = this.containers.pop() ?? null
      this.rule = this.rules.pop() ?? null
      this.isArray = this.isArrayStack.pop() ?? false
      this.arrayIndex = this.arrayIndexStack.pop() ?? -1
      this.key = typeof poppedKey === 'string' ? poppedKey : null
      this.addToCurrent(value)
    } else {
      this.done = true
    }
  }

  private saveValue(value: unknown): void {
    if (this.done) {
      this.currentValue = value
      return
    }
    if (this.isArray) {
      this.arrayIndex++
    }
    this.addToCurrent(value)
  }

  private addToCurrent(value: unknown): void {
    if (this.isArray) {
      if (this.rule instanceof NormalizedArrayRule) {
        this.rule.add(this.currentValue, value)
      } else if (Array.isArray(this.currentValue)) {
        this.currentValue.push(value)
      }
      return
    }
    const key = this.key ?? ''
    if (this.rule instanceof NormalizedObjectRule) {
      this.rule.add(this.currentValue, key, value)
    } else if (isObjectRecord(this.currentValue)) {
      setPlainObjectProperty(this.currentValue, key, value)
    }
    this.key = null
  }
}
