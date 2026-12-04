import { asRecord, parseJsoncObject } from '../workspace-setup/setup-script-import-parsers'

// Mirrors VS Code's explorer.fileNesting (explorerFileNestingTrie.ts, files.contribution.ts).

export type FileNestingPatterns = Record<string, string>

export type FileNestingConfig = {
  expand: boolean
  patterns: FileNestingPatterns
}

export const DEFAULT_FILE_NESTING_PATTERNS: FileNestingPatterns = {
  '*.ts': '${capture}.js',
  '*.js': '${capture}.js.map, ${capture}.min.js, ${capture}.d.ts',
  '*.jsx': '${capture}.js',
  '*.tsx': '${capture}.ts',
  'tsconfig.json': 'tsconfig.*.json',
  'package.json': 'package-lock.json, yarn.lock, pnpm-lock.yaml, bun.lockb, bun.lock'
}

const SUBSTITUTION_TOKEN = /\$[({](capture|basename|dirname|extname)[)}]/g

/** Null when the settings file does not turn nesting on. */
export function parseFileNestingConfig(content: string | null): FileNestingConfig | null {
  const settings = parseJsoncObject(content)
  if (settings?.['explorer.fileNesting.enabled'] !== true) {
    return null
  }
  // VS Code merges object settings over their defaults; an empty string switches one off.
  const patterns: FileNestingPatterns = { ...DEFAULT_FILE_NESTING_PATTERNS }
  const userPatterns = asRecord(settings['explorer.fileNesting.patterns'])
  for (const [parent, children] of Object.entries(userPatterns ?? {})) {
    if (typeof children === 'string') {
      patterns[parent] = children
    }
  }
  return { expand: settings['explorer.fileNesting.expand'] !== false, patterns }
}

type ParentRule = {
  prefix: string
  suffix: string | null
  childTemplates: string[]
}

function compileParentRules(
  patterns: FileNestingPatterns,
  fold: (name: string) => string
): { exact: Map<string, ParentRule[]>; wildcard: ParentRule[] } {
  const exact = new Map<string, ParentRule[]>()
  const wildcard: ParentRule[] = []
  for (const [rawParent, rawChildren] of Object.entries(patterns)) {
    const [prefix, suffix, ...extraStars] = fold(rawParent.trim()).split('*')
    const childTemplates = rawChildren
      .split(',')
      .map((child) => fold(child.replaceAll('​', '').trim()))
      .filter((child) => child !== '' && child.indexOf('*') === child.lastIndexOf('*'))
    if ((!prefix && suffix === undefined) || extraStars.length > 0 || !childTemplates.length) {
      continue
    }
    const rule = { prefix, suffix: suffix ?? null, childTemplates }
    if (suffix === undefined) {
      exact.set(prefix, [...(exact.get(prefix) ?? []), rule])
    } else {
      wildcard.push(rule)
    }
  }
  return { exact, wildcard }
}

function substitute(template: string, values: Record<string, string>): string {
  return template.replace(SUBSTITUTION_TOKEN, (_token, key: string) => values[key] ?? '')
}

function lowerBound(sorted: readonly string[], target: string): number {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (sorted[middle] < target) {
      low = middle + 1
    } else {
      high = middle
    }
  }
  return low
}

/** For each file, the files in the same folder that a pattern makes its parent, in listing order. */
function findDirectParents(
  names: readonly string[],
  dirName: string,
  patterns: FileNestingPatterns,
  fold: (name: string) => string
): Map<string, string[]> {
  const { exact, wildcard } = compileParentRules(patterns, fold)
  const byFolded = new Map(names.map((name) => [fold(name), name]))
  const sorted = [...byFolded.keys()].sort()
  const parentsByChild = new Map<string, string[]>()
  const addParent = (foldedChild: string, parent: string): void => {
    const child = byFolded.get(foldedChild)
    if (child === undefined || child === parent) {
      return
    }
    const parents = parentsByChild.get(child)
    if (!parents) {
      parentsByChild.set(child, [parent])
    } else if (parents.at(-1) !== parent) {
      parents.push(parent)
    }
  }

  for (const parent of names) {
    const folded = fold(parent)
    const lastDot = folded.lastIndexOf('.')
    const attributes = {
      dirname: fold(dirName),
      basename: lastDot < 1 ? folded : folded.slice(0, lastDot),
      extname: lastDot < 1 ? '' : folded.slice(lastDot + 1)
    }
    const matching = [
      ...(exact.get(folded) ?? []),
      ...wildcard.filter(
        (rule) =>
          folded.length >= rule.prefix.length + (rule.suffix?.length ?? 0) &&
          folded.startsWith(rule.prefix) &&
          folded.endsWith(rule.suffix ?? '')
      )
    ]
    for (const rule of matching) {
      const capture =
        rule.suffix === null
          ? ''
          : folded.slice(rule.prefix.length, folded.length - rule.suffix.length)
      const values = { ...attributes, capture }
      for (const template of rule.childTemplates) {
        // Split before substituting so a `*` inside a file name never acts as a wildcard.
        const [head, tail] = template.split('*').map((part) => substitute(part, values))
        if (tail === undefined) {
          addParent(head, parent)
          continue
        }
        // Walk only the names sharing the prefix, so large folders do not cost files squared.
        for (let i = lowerBound(sorted, head); sorted[i]?.startsWith(head); i += 1) {
          if (sorted[i].length >= head.length + tail.length && sorted[i].endsWith(tail)) {
            addParent(sorted[i], parent)
          }
        }
      }
    }
  }
  return parentsByChild
}

/** Files from which following parents reaches a file that has none. */
function findNamesReachingRoot(
  names: readonly string[],
  parentsByChild: ReadonlyMap<string, readonly string[]>
): Set<string> {
  const childrenByParent = new Map<string, string[]>()
  for (const [child, parents] of parentsByChild) {
    for (const parent of parents) {
      const children = childrenByParent.get(parent)
      if (children) {
        children.push(child)
      } else {
        childrenByParent.set(parent, [child])
      }
    }
  }
  const reached = new Set(names.filter((name) => !parentsByChild.has(name)))
  const queue = [...reached]
  for (let i = 0; i < queue.length; i += 1) {
    for (const child of childrenByParent.get(queue[i]) ?? []) {
      if (!reached.has(child)) {
        reached.add(child)
        queue.push(child)
      }
    }
  }
  return reached
}

/**
 * Groups one folder's files into parent → nested names, both in listing order. Nests are one level
 * deep, and files that parent each other in a cycle stay top-level.
 */
export function groupNestedFiles(
  names: readonly string[],
  dirName: string,
  patterns: FileNestingPatterns,
  options: { caseInsensitive: boolean }
): Map<string, string[]> {
  const fold = options.caseInsensitive
    ? (name: string) => name.toLowerCase()
    : (name: string) => name
  const parentsByChild = findDirectParents(names, dirName, patterns, fold)
  const reachesRoot = findNamesReachingRoot(names, parentsByChild)
  const findRoot = (name: string, seen: Set<string>): string | null => {
    // Skipping files that lead to no root keeps all-cyclic patterns like `"*": "*"` linear.
    if (seen.has(name) || !reachesRoot.has(name)) {
      return null
    }
    seen.add(name)
    const parents = parentsByChild.get(name)
    if (!parents) {
      return name
    }
    for (const parent of parents) {
      const root = findRoot(parent, seen)
      if (root !== null) {
        return root
      }
    }
    return null
  }

  const nests = new Map<string, string[]>()
  for (const name of names) {
    // VS Code repeats a file under every root; tree rows are keyed by path, so the first one wins.
    const root = findRoot(name, new Set())
    if (root === null || root === name) {
      continue
    }
    const children = nests.get(root)
    if (children) {
      children.push(name)
    } else {
      nests.set(root, [name])
    }
  }
  return nests
}
