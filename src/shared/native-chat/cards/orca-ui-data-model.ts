// A card's data model: plain JSON addressed by JSON Pointer (RFC 6901), as A2UI bindings use it.

export type OrcaUiJson = null | boolean | number | string | OrcaUiJson[] | OrcaUiObject

// oxlint-disable-next-line typescript/consistent-indexed-object-style -- a recursive alias needs an index signature.
export type OrcaUiObject = { [key: string]: OrcaUiJson }

/** Largest array index a write may create, so a bad path can't allocate a huge array. */
const ORCA_UI_MAX_ARRAY_INDEX = 10_000
/** Deepest pointer a card may use; reads and writes recurse per segment. */
const MAX_POINTER_SEGMENTS = 32

export function isOrcaUiObject(value: unknown): value is OrcaUiObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The pointer's reference tokens; null when it isn't a pointer. "" and "/" both mean the root. */
export function orcaUiPointerSegments(path: string): string[] | null {
  if (path === '' || path === '/') {
    return []
  }
  if (!path.startsWith('/')) {
    return null
  }
  const segments = path.slice(1).split('/')
  return segments.length > MAX_POINTER_SEGMENTS
    ? null
    : segments.map((segment) => segment.replace(/~1/g, '/').replace(/~0/g, '~'))
}

/** A binding path's absolute segments: "/a/b" from the root, "b" relative to a template item's scope. */
export function orcaUiResolvePath(scope: readonly string[], path: string): string[] | null {
  if (path.startsWith('/') || path === '') {
    return orcaUiPointerSegments(path)
  }
  const relative = orcaUiPointerSegments(`/${path}`)
  return relative && scope.length + relative.length <= MAX_POINTER_SEGMENTS
    ? [...scope, ...relative]
    : null
}

export function orcaUiPointer(segments: readonly string[]): string {
  return segments.length === 0
    ? '/'
    : segments.map((s) => `/${s.replace(/~/g, '~0').replace(/\//g, '~1')}`).join('')
}

function arrayIndex(segment: string): number | null {
  return /^(?:0|[1-9][0-9]{0,4})$/.test(segment) ? Number(segment) : null
}

export function orcaUiGetAt(root: OrcaUiJson | undefined, segments: readonly string[]): unknown {
  let current: unknown = root
  for (const segment of segments) {
    if (Array.isArray(current)) {
      const index = arrayIndex(segment)
      current = index === null ? undefined : current[index]
    } else if (isOrcaUiObject(current) && Object.hasOwn(current, segment)) {
      current = current[segment]
    } else {
      return undefined
    }
  }
  return current
}

/** A copy of root with value at segments (undefined deletes), creating objects on the way; root when the path can't hold it. */
export function orcaUiSetAt(
  root: OrcaUiJson | undefined,
  segments: readonly string[],
  value: OrcaUiJson | undefined
): OrcaUiJson | undefined {
  if (segments.length === 0) {
    return value
  }
  const [head, ...rest] = segments
  if (Array.isArray(root)) {
    const index = arrayIndex(head)
    if (index === null || index > Math.min(root.length, ORCA_UI_MAX_ARRAY_INDEX)) {
      return root
    }
    const copy = root.slice()
    const next = orcaUiSetAt(copy[index], rest, value)
    if (next === undefined) {
      copy.splice(index, 1)
    } else {
      copy[index] = next
    }
    return copy
  }
  const base: OrcaUiObject = isOrcaUiObject(root) ? root : {}
  const next = orcaUiSetAt(Object.hasOwn(base, head) ? base[head] : undefined, rest, value)
  // A computed key defines an own property: "__proto__" can't replace the prototype.
  const copy: OrcaUiObject = { ...base, [head]: next as OrcaUiJson }
  if (next === undefined) {
    delete copy[head]
  }
  return copy
}

// An assignment to "__proto__" would replace the prototype rather than add a key.
function defineKey(target: OrcaUiObject, key: string, value: OrcaUiJson): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true
  })
}

/** Writes into a model the caller owns (a fresh copy), creating objects on the way. */
export function orcaUiWriteInPlace(
  root: OrcaUiObject,
  segments: readonly string[],
  value: OrcaUiJson
): void {
  let parent: OrcaUiJson = root
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]
    const last = index === segments.length - 1
    if (Array.isArray(parent)) {
      const at = arrayIndex(segment)
      if (at === null || at > Math.min(parent.length, ORCA_UI_MAX_ARRAY_INDEX)) {
        return
      }
      if (!last && (typeof parent[at] !== 'object' || parent[at] === null)) {
        parent[at] = {}
      }
      if (last) {
        parent[at] = value
        return
      }
      parent = parent[at]
    } else if (isOrcaUiObject(parent)) {
      const child = Object.hasOwn(parent, segment) ? parent[segment] : undefined
      if (last || typeof child !== 'object' || child === null) {
        defineKey(parent, segment, last ? value : {})
      }
      if (last) {
        return
      }
      parent = parent[segment]
    } else {
      return
    }
  }
}
