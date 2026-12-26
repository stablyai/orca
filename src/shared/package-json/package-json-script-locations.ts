import { parseTree, type Node } from 'jsonc-parser'

export type PackageJsonScriptLocation = {
  name: string
  command: string
  /** 1-based line of the script's key. */
  line: number
}

export function isPackageJsonPath(filePath: string): boolean {
  return /(^|[\\/])package\.json$/.test(filePath)
}

export function findPackageJsonScriptLocations(text: string): PackageJsonScriptLocation[] {
  const root = parseTree(text, [], { allowTrailingComma: true, disallowComments: false })
  const scripts = root?.type === 'object' ? getPropertyValue(root, 'scripts') : undefined
  if (scripts?.type !== 'object' || !scripts.children) {
    return []
  }

  const lineStarts = computeLineStarts(text)
  const locations: PackageJsonScriptLocation[] = []
  for (const property of scripts.children) {
    const [key, value] = property.children ?? []
    if (key?.type !== 'string' || value?.type !== 'string') {
      continue
    }
    const name: unknown = key.value
    const command: unknown = value.value
    if (typeof name !== 'string' || name.length === 0 || typeof command !== 'string') {
      continue
    }
    locations.push({
      name,
      command,
      line: lineAtOffset(lineStarts, key.offset)
    })
  }
  return locations
}

/** The `packageManager` field as typed, so an unsaved edit already picks the manager. */
export function findPackageJsonPackageManagerField(text: string): unknown {
  const root = parseTree(text, [], { allowTrailingComma: true, disallowComments: false })
  return root?.type === 'object' ? getPropertyValue(root, 'packageManager')?.value : undefined
}

function getPropertyValue(objectNode: Node, propertyName: string): Node | undefined {
  // Last duplicate wins, matching JSON.parse and npm.
  let match: Node | undefined
  for (const property of objectNode.children ?? []) {
    const [key, value] = property.children ?? []
    if (key?.value === propertyName) {
      match = value
    }
  }
  return match
}

function computeLineStarts(text: string): number[] {
  const starts = [0]
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      starts.push(i + 1)
    }
  }
  return starts
}

function lineAtOffset(lineStarts: number[], offset: number): number {
  let low = 0
  let high = lineStarts.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (lineStarts[mid] <= offset) {
      low = mid
    } else {
      high = mid - 1
    }
  }
  return low + 1
}
