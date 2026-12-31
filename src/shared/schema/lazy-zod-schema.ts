import type { ZodType } from 'zod'

declare const __ORCA_BUN_AOT__: boolean | undefined

type GlobalWithZodInternals = typeof globalThis & {
  __zod_globalConfig?: Record<string, unknown>
  __zod_globalRegistry?: unknown
}

// Zod v4's default JIT uses new Function(), which runs in the slow interpreter inside JIT-less Bun AOT binaries.
export function enableZodJitlessForBunAot(): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Reads Zod v4's optional globalThis singleton directly without aliasing globalThis.
  const existing = (globalThis as GlobalWithZodInternals).__zod_globalConfig
  if (typeof existing === 'object' && existing !== null) {
    existing.jitless = true
  } else {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Initializes Zod v4's globalThis singleton directly without aliasing globalThis.
    ;(globalThis as GlobalWithZodInternals).__zod_globalConfig = { jitless: true }
  }
}

if (typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) {
  enableZodJitlessForBunAot()
}

type ZodGlobalRegistryLike = {
  get(schema: object): Record<string, unknown> | undefined
  add(schema: object, meta: Record<string, unknown>): unknown
}

function isZodGlobalRegistryLike(value: unknown): value is ZodGlobalRegistryLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'get') === 'function' &&
    typeof Reflect.get(value, 'add') === 'function'
  )
}

function getZodGlobalRegistry(): ZodGlobalRegistryLike | undefined {
  // Zod v4 publishes its singleton registry on globalThis when any schema constructs; reading it here avoids an eager runtime import of 'zod'.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Reads Zod v4's optional globalThis singleton directly without aliasing globalThis.
  const candidate = (globalThis as GlobalWithZodInternals).__zod_globalRegistry
  return isZodGlobalRegistryLike(candidate) ? candidate : undefined
}

const lazyResolvers = new WeakMap<object, () => ZodType>()

type LazyZodCache<T extends ZodType> = {
  internals?: object
  safeParse?: T['safeParse']
  parse?: T['parse']
  safeParseAsync?: T['safeParseAsync']
  parseAsync?: T['parseAsync']
}

/**
 * Defers Zod v4 schema construction until first property access so unused RPC/IPC
 * contracts retain ~64 bytes instead of dozens of live schema/closure/Set objects.
 */
/*@__NO_SIDE_EFFECTS__*/
export function lazyZodSchema<T extends ZodType>(factory: () => T): T {
  let materialized: T | undefined
  let cache: LazyZodCache<T> | undefined
  const resolve = (): T => {
    if (materialized === undefined) {
      materialized = factory()
      // globalRegistry keys `.meta()` entries by schema identity; consumers like
      // z.toJSONSchema traverse the proxy, so mirror the entry under it too.
      const registry = getZodGlobalRegistry()
      const meta = registry?.get(materialized)
      if (meta !== undefined) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The proxy forwards every ZodType member of the materialized T instance.
        registry?.add(proxy as unknown as T, meta)
      }
    }
    return materialized
  }
  // z.toJSONSchema keys its seen-map by the object it traverses (this proxy), but the
  // classic `_zod.processJSONSchema` closure passes the materialized instance to core
  // processors, which then miss that map and crash. Hiding it makes core processSchema
  // fall back to the identical ctx.processors[def.type] called with the proxy itself.
  const internals = (schema: T): object => {
    cache ??= {}
    if (cache.internals === undefined) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ZodType['_zod'] internals are always a non-null object.
      cache.internals = new Proxy(schema._zod as unknown as object, {
        get(target, prop) {
          if (prop === 'processJSONSchema') {
            return undefined
          }
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Dynamic Proxy forwarding reads any PropertyKey off the materialized schema's _zod internals.
          return (target as Record<PropertyKey, unknown>)[prop]
        },
        has(target, prop) {
          return prop === 'processJSONSchema' ? false : Reflect.has(target, prop)
        }
      })
    }
    return cache.internals
  }
  const proxy = new Proxy(
    {},
    {
      get(_target, prop) {
        const schema = resolve()
        if (prop === '_zod') {
          return internals(schema)
        }
        if (prop === 'safeParse') {
          cache ??= {}
          return (cache.safeParse ??= schema.safeParse.bind(schema))
        }
        if (prop === 'parse') {
          cache ??= {}
          return (cache.parse ??= schema.parse.bind(schema))
        }
        if (prop === 'safeParseAsync') {
          cache ??= {}
          return (cache.safeParseAsync ??= schema.safeParseAsync.bind(schema))
        }
        if (prop === 'parseAsync') {
          cache ??= {}
          return (cache.parseAsync ??= schema.parseAsync.bind(schema))
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Dynamic Proxy forwarding accesses any PropertyKey on the materialized ZodType instance.
        const value: unknown = (schema as Record<PropertyKey, unknown>)[prop]
        return typeof value === 'function' ? value.bind(schema) : value
      },
      has(_target, prop) {
        return Reflect.has(resolve(), prop)
      },
      ownKeys() {
        return Reflect.ownKeys(resolve())
      },
      getOwnPropertyDescriptor(_target, prop) {
        const descriptor = Reflect.getOwnPropertyDescriptor(resolve(), prop)
        return descriptor ? { ...descriptor, configurable: true } : undefined
      },
      getPrototypeOf() {
        return Reflect.getPrototypeOf(resolve())
      }
    }
  )
  lazyResolvers.set(proxy, resolve)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Proxy forwards every ZodType property, prototype, and method to the materialized T instance.
  return proxy as T
}

export function unwrapLazyZodSchema<T extends ZodType>(schema: T): T {
  const resolve = lazyResolvers.get(schema)
  if (!resolve) {
    return schema
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: lazyResolvers only registers resolve() created for this exact T proxy.
  return resolve() as T
}
