import { compareFileNames } from '../../file-listing/file-name-sort'
import { mapWithConcurrency } from '../../concurrency/map-with-concurrency'
import { hasRuntimeRpcErrorCode } from '../../remote-runtime/rpc/runtime-rpc-error-code'
import { getPathDecoration } from './git-path-decoration'
import type { GitStatusEntry } from './git-status-types'

const MAX_EXPANDED = 32
const MAX_COLLAPSED = 10

type Entry = Pick<GitStatusEntry, 'path' | 'status' | 'submodule'>
export type ExpandedCheckoutFolder = { path: string; marker: boolean; paged?: boolean }
type Batch = { expanded: string[]; collapsed: string[] }
export type CheckoutPlan = Batch & { folders: string[] }
export type CheckoutRows = { path: string; entries: Entry[] }[]

export function parseCheckoutPlan(key: string): CheckoutPlan {
  const plan: CheckoutPlan = JSON.parse(key)
  return plan
}

export function hasGitMarker(entries: readonly { name: string; isSymlink?: boolean }[]): boolean {
  return entries.some((entry) => entry.name === '.git' && !entry.isSymlink)
}

function untrackedDirectory(entry: Entry): boolean {
  return entry.status === 'untracked' && entry.path.endsWith('/')
}

function treeOrder(a: string, b: string): number {
  const left = a.split('/')
  const right = b.split('/')
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] !== right[i]) {
      return compareFileNames(left[i], right[i])
    }
  }
  return left.length - right.length
}

function candidates(entries: readonly Entry[], folders: readonly ExpandedCheckoutFolder[]): Batch {
  const checkouts = new Map<string, string>()
  const untracked: string[] = []
  for (const entry of entries) {
    if (entry.submodule) {
      checkouts.set(entry.path, entry.path)
    } else if (untrackedDirectory(entry)) {
      const path = entry.path.slice(0, -1)
      checkouts.set(path, path)
      untracked.push(path)
    }
  }
  if (!checkouts.size) {
    return {
      expanded: folders
        .filter((f) => f.marker)
        .map((f) => f.path)
        .sort(treeOrder),
      collapsed: []
    }
  }
  const listed = new Set(folders.map((folder) => folder.path))
  const expanded: string[] = []
  for (const { path, marker } of folders) {
    const gitPath = getPathDecoration(checkouts, path)
    if (gitPath && (gitPath === path || !listed.has(gitPath))) {
      expanded.push(gitPath)
    } else if (marker) {
      expanded.push(path)
    }
  }
  const open = new Set(expanded)
  return {
    expanded: expanded.sort(treeOrder),
    collapsed: untracked.filter((path) => !open.has(path))
  }
}

export function checkoutPlan(
  entries: readonly Entry[],
  folders: readonly ExpandedCheckoutFolder[]
): CheckoutPlan | null {
  const { expanded, collapsed } = candidates(entries, folders)
  if (!expanded.length && !collapsed.length) {
    return null
  }
  const selected = expanded.slice(0, MAX_EXPANDED)
  return {
    expanded: selected,
    collapsed: collapsed.slice(0, MAX_COLLAPSED),
    folders:
      selected.length === MAX_EXPANDED
        ? []
        : folders
            .filter(
              (folder) =>
                folder.paged &&
                !folder.marker &&
                selected.some((path) => folder.path.startsWith(`${path}/`))
            )
            .map((folder) => folder.path)
  }
}

export async function readCheckoutRows(
  plan: CheckoutPlan,
  read: (path: string) => Promise<readonly Entry[]>,
  signal?: AbortSignal
): Promise<CheckoutRows | null> {
  let unavailable = false
  const seen = new Set<string>()
  const results: CheckoutRows = []
  let open = MAX_EXPANDED
  let closed = MAX_COLLAPSED
  let batch: Batch = plan
  while (!signal?.aborted) {
    const paths: string[] = []
    for (const path of batch.expanded) {
      if (open && !seen.has(path)) {
        seen.add(path)
        paths.push(path)
        open--
      }
    }
    for (const path of batch.collapsed) {
      if (closed && !seen.has(path)) {
        seen.add(path)
        paths.push(path)
        closed--
      }
    }
    if (!paths.length) {
      break
    }
    const rows = await mapWithConcurrency(paths, 4, async (path) => {
      if (signal?.aborted || unavailable) {
        return null
      }
      try {
        const entries = await read(path)
        return {
          path,
          entries: entries.map((entry) => ({ ...entry, path: `${path}/${entry.path}` }))
        }
      } catch (error) {
        if (
          hasRuntimeRpcErrorCode(error, 'method_not_found') ||
          hasRuntimeRpcErrorCode(error, 'forbidden')
        ) {
          unavailable = true
        }
        return null
      }
    })
    if (unavailable) {
      return null
    }
    const next: Entry[] = []
    for (const row of rows) {
      if (row) {
        results.push(row)
        next.push(...row.entries)
      }
    }
    if (!open && !closed) {
      break
    }
    batch = candidates(
      next,
      plan.folders.map((path) => ({ path, marker: false }))
    )
  }
  return results
}

export function sameCheckoutRows(a: CheckoutRows, b: CheckoutRows): boolean {
  return (
    a.length === b.length &&
    a.every(({ path, entries }, i) => {
      const next = b[i]
      return (
        path === next.path &&
        entries.length === next.entries.length &&
        entries.every((entry, j) => {
          const other = next.entries[j]
          return (
            entry.path === other.path &&
            entry.status === other.status &&
            !!entry.submodule === !!other.submodule
          )
        })
      )
    })
  )
}

export function explorerStatusEntries(
  root: readonly Entry[],
  rows: CheckoutRows = []
): readonly Entry[] {
  if (!rows.length && !root.some(untrackedDirectory)) {
    return root
  }
  const owners = new Set(rows.map((row) => row.path))
  const entries: Entry[] = []
  function append(owner: string, source: readonly Entry[]): void {
    for (const entry of source) {
      if (untrackedDirectory(entry)) {
        continue
      }
      let end = entry.path.lastIndexOf('/')
      while (end > owner.length && !owners.has(entry.path.slice(0, end))) {
        end = entry.path.lastIndexOf('/', end - 1)
      }
      if (end <= owner.length) {
        entries.push(entry)
      }
    }
  }
  append('', root)
  for (const row of rows) {
    append(row.path, row.entries)
  }
  return entries
}
