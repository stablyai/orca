import { isAlias, isMap, isScalar, isSeq, parseAllDocuments, visit, type Document } from 'yaml'

type ResolveAlias = (node: unknown) => unknown

/** Linear, unlike `alias.resolve()`, which walks the document for each alias. */
function createAliasResolver(document: Document): ResolveAlias {
  const anchors = new Map<string, unknown>()
  const targets = new Map<unknown, unknown>()
  visit(document, {
    Node(_key, node) {
      if (isAlias(node)) {
        if (!anchors.has(node.source)) {
          throw new Error('Unknown alias')
        }
        targets.set(node, anchors.get(node.source))
      } else if (node.anchor) {
        anchors.set(node.anchor, node)
      }
    }
  })
  return (node) => (targets.has(node) ? targets.get(node) : node)
}

function isBlank(node: unknown): boolean {
  if (isMap(node) || isSeq(node)) {
    return node.items.length === 0
  }
  const value = isScalar(node) ? node.value : node
  return value == null || value === false || (typeof value === 'string' && !value.trim())
}

/** Looks at duplicate and merged keys too; `seen` keeps shared maps from being read again. */
function someEntry(
  map: unknown,
  resolve: ResolveAlias,
  seen: Set<unknown>,
  test: (name: string, value: unknown) => boolean
): boolean {
  if (!isMap(map) || seen.has(map)) {
    return false
  }
  seen.add(map)
  return map.items.some((pair) => {
    const key = resolve(pair.key)
    const name = isScalar(key) ? key.value : undefined
    const value = resolve(pair.value)
    if (typeof name === 'symbol' || name === '<<') {
      const sources = isSeq(value) ? value.items : [value]
      return sources.some((source) => someEntry(resolve(source), resolve, seen, test))
    }
    return test(String(name).trim().toLowerCase(), value)
  })
}

// In `{archive:./x}` the missing space makes the script part of the key.
const isFilledArchive = (name: string, value: unknown): boolean =>
  isBlank(value) ? name.startsWith('archive:') : name === 'archive'

function documentMayHideArchive(document: Document): boolean {
  if (document.errors.length > 0) {
    return true
  }
  const root = document.contents
  if (!isMap(root)) {
    return !isBlank(root)
  }
  const resolve = createAliasResolver(document)
  const seenScripts = new Set<unknown>()
  return someEntry(
    root,
    resolve,
    new Set(),
    (name, value) =>
      isFilledArchive(name, value) ||
      (name === 'scripts' &&
        (isMap(value) ? someEntry(value, resolve, seenScripts, isFilledArchive) : !isBlank(value)))
  )
}

/** For an orca.yaml that gave no archive script: true when it may still hold one Orca can't use. */
export function mayHideArchiveScript(content: string): boolean {
  if (content.includes('\0') || !content.trim()) {
    return true
  }
  try {
    // The loader reads only the first document, and takes a lone CR for text.
    return parseAllDocuments(content.replace(/\r\n?/g, '\n'), {
      keepSourceTokens: false,
      merge: true,
      logLevel: 'silent',
      prettyErrors: false,
      // The loader checks duplicates; that takes quadratic time.
      uniqueKeys: false
    }).some(documentMayHideArchive)
  } catch {
    return true
  }
}
