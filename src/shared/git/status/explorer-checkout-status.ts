import { mapWithConcurrency } from '../../concurrency/map-with-concurrency'
import type { GitStatusEntry } from './git-status-types'

const MAX_EXPANDED = 32
const MAX_COLLAPSED = 10

type Entry = Pick<GitStatusEntry, 'path' | 'status' | 'submodule'>
type Expanded = { path: string; marker: boolean }
type Batch = { expanded: string[]; collapsed: string[] }
export type CheckoutPlan = Batch & { folders: string[] }
export type CheckoutRows = { path: string; entries: Entry[] }[]

export function hasGitMarker(entries: readonly { name: string; isSymlink?: boolean }[]): boolean {
  return entries.some((entry) => entry.name === '.git' && !entry.isSymlink)
}

function untrackedDirectory(entry: Entry): boolean {
  return entry.status === 'untracked' && entry.path.endsWith('/')
}

function candidates(entries: readonly Entry[], folders: readonly Expanded[]): Batch {
  const checkouts = new Set<string>()
  const untracked: string[] = []
  for (const entry of entries) {
    if (entry.submodule) {
      checkouts.add(entry.path)
    } else if (untrackedDirectory(entry)) {
      const path = entry.path.slice(0, -1)
      checkouts.add(path)
      untracked.push(path)
    }
  }
  const expanded = folders
    .filter((folder) => folder.marker || checkouts.has(folder.path))
    .map((folder) => folder.path)
  const open = new Set(expanded)
  return { expanded, collapsed: untracked.filter((path) => !open.has(path)) }
}

export function checkoutPlan(
  entries: readonly Entry[],
  folders: readonly Expanded[]
): CheckoutPlan | null {
  const { expanded, collapsed } = candidates(entries, folders)
  if (!expanded.length && !collapsed.length) {
    return null
  }
  const selected = expanded.slice(0, MAX_EXPANDED)
  return {
    expanded: selected,
    collapsed: collapsed.slice(0, MAX_COLLAPSED),
    folders: folders
      .filter((folder) => selected.some((path) => folder.path.startsWith(`${path}/`)))
      .map((folder) => folder.path)
  }
}

export async function readCheckoutRows(
  plan: CheckoutPlan,
  read: (path: string) => Promise<readonly Entry[]>,
  signal?: AbortSignal
): Promise<CheckoutRows> {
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
      if (signal?.aborted) {
        return null
      }
      try {
        const entries = await read(path)
        return {
          path,
          entries: entries.map((entry) => ({ ...entry, path: `${path}/${entry.path}` }))
        }
      } catch {
        return null
      }
    })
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
