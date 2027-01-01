import { getLineagePlacementRows, type LineagePlacementRows } from './worktree-lineage-placement'

const EMPTY_OCCURRENCES: readonly never[] = []

export type OccurrenceSectionPath = {
  key: string
  parent?: OccurrenceSectionPath
}

export type WorktreeOccurrence<Row> = {
  key: string
  row: Row
  owningSectionKey?: string
  sectionKey: string
  placement: 'pinned' | 'natural'
  sectionPath: OccurrenceSectionPath
  parent?: WorktreeOccurrence<Row>
  depth: number
  childCount: number
  isLastChild: boolean
  showProjectName: boolean
}

export type WorktreeOccurrenceSection<Row> = {
  key: string
  items: readonly Row[]
  revealPath?: OccurrenceSectionPath
  placement?: 'pinned' | 'natural'
}

export type WorktreeOccurrencePlan<Row> = {
  bySection: ReadonlyMap<string, readonly WorktreeOccurrence<Row>[]>
  preferredByIdentity: ReadonlyMap<string, WorktreeOccurrence<Row>>
}

type PlacedSection<Row> = {
  key: string
  items: readonly Row[]
  sectionPath: OccurrenceSectionPath
  placement: 'pinned' | 'natural'
}

type PlaceOccurrence<Row> = (
  section: PlacedSection<Row>,
  row: Row,
  identity: string,
  isLastChild: boolean,
  childCount: number,
  parent?: WorktreeOccurrence<Row>
) => WorktreeOccurrence<Row>

function hasLineageChild<Row>(
  items: readonly Row[],
  parentByIdentity: ReadonlyMap<string, string>,
  identityOf: (row: Row) => string
): boolean {
  for (const row of items) {
    if (parentByIdentity.has(identityOf(row))) {
      return true
    }
  }
  return false
}

/** A section without children: every row once, in order. */
function planFlatSection<Row>(
  section: PlacedSection<Row>,
  identityOf: (row: Row) => string,
  place: PlaceOccurrence<Row>
): WorktreeOccurrence<Row>[] {
  const { items } = section
  if (items.length === 1) {
    return [place(section, items[0], identityOf(items[0]), true, 0)]
  }
  const occurrences: WorktreeOccurrence<Row>[] = []
  const emitted = new Set<string>()
  const lastIndex = items.length - 1
  for (let i = 0; i < items.length; i += 1) {
    const row = items[i]
    const identity = identityOf(row)
    if (emitted.has(identity)) {
      continue
    }
    emitted.add(identity)
    occurrences.push(place(section, row, identity, i === lastIndex, 0))
  }
  return occurrences
}

/** A section with children: each root directly followed by its descendants. */
function planLineageSection<Row>(
  section: PlacedSection<Row>,
  parentByIdentity: ReadonlyMap<string, string>,
  identityOf: (row: Row) => string,
  place: PlaceOccurrence<Row>
): WorktreeOccurrence<Row>[] {
  const { roots, children } = groupByParent(section.items, parentByIdentity, identityOf)
  const occurrences: WorktreeOccurrence<Row>[] = []
  const emitted = new Set<string>()
  const pending: { row: Row; parent?: WorktreeOccurrence<Row>; isLastChild: boolean }[] = []
  const emitTree = (root: Row, isLastRoot: boolean): void => {
    pending.push({ row: root, isLastChild: isLastRoot })
    while (pending.length > 0) {
      const next = pending.pop()
      if (!next) {
        continue
      }
      const identity = identityOf(next.row)
      if (emitted.has(identity)) {
        continue
      }
      emitted.add(identity)
      const descendants = children.get(identity)
      const occurrence = place(
        section,
        next.row,
        identity,
        next.isLastChild,
        descendants ? descendants.length : 0,
        next.parent
      )
      occurrences.push(occurrence)
      if (descendants) {
        for (let i = descendants.length - 1; i >= 0; i -= 1) {
          pending.push({
            row: descendants[i],
            parent: occurrence,
            isLastChild: i === descendants.length - 1
          })
        }
      }
    }
  }
  const lastRootIndex = roots.length - 1
  for (let i = 0; i < roots.length; i += 1) {
    emitTree(roots[i], i === lastRootIndex)
  }
  // Why: malformed older-peer cycles must not erase the entire list.
  for (const row of section.items) {
    if (!emitted.has(identityOf(row))) {
      emitTree(row, true)
    }
  }
  return occurrences
}

/** A row whose parent is not in the section counts as a root. */
function groupByParent<Row>(
  items: readonly Row[],
  parentByIdentity: ReadonlyMap<string, string>,
  identityOf: (row: Row) => string
): { roots: Row[]; children: Map<string, Row[]> } {
  const members = new Set<string>()
  for (const row of items) {
    members.add(identityOf(row))
  }
  const children = new Map<string, Row[]>()
  const roots: Row[] = []
  for (const row of items) {
    const parent = parentByIdentity.get(identityOf(row))
    if (parent === undefined || !members.has(parent)) {
      roots.push(row)
      continue
    }
    const siblings = children.get(parent)
    if (siblings) {
      siblings.push(row)
    } else {
      children.set(parent, [row])
    }
  }
  return { roots, children }
}

/** Compute placement/disclosure before collapse removes occurrences. */
export function buildWorktreeOccurrencePlan<
  Row,
  Section extends WorktreeOccurrenceSection<Row>
>(args: {
  rows: readonly Row[]
  childrenByParentIdentity: ReadonlyMap<string, readonly Row[]>
  identityOf: (row: Row) => string
  isPinned: (row: Row) => boolean
  duplicatePinned: boolean
  sectionsOf: (placement: LineagePlacementRows<Row>) => readonly Section[]
  owningSectionOf?: (row: Row) => { key: string; label: string }
  owningSectionKeyOf?: (row: Row) => string
  projectIdOf?: (row: Row) => string
}): WorktreeOccurrencePlan<Row> & { sections: readonly Section[] } {
  const { identityOf, childrenByParentIdentity, owningSectionOf } = args
  const owningSectionKeyOf =
    args.owningSectionKeyOf ??
    (owningSectionOf ? (row: Row): string => owningSectionOf(row).key : undefined)
  const sections = args.sectionsOf(getLineagePlacementRows(args))
  const hasLineage = childrenByParentIdentity.size > 0
  let parentByIdentity: Map<string, string> | undefined
  if (hasLineage) {
    parentByIdentity = new Map<string, string>()
    for (const [parent, children] of childrenByParentIdentity) {
      for (const child of children) {
        parentByIdentity.set(identityOf(child), parent)
      }
    }
  }
  const bySection = new Map<string, readonly WorktreeOccurrence<Row>[]>()
  const preferredByIdentity = new Map<string, WorktreeOccurrence<Row>>()
  const place: PlaceOccurrence<Row> = (section, row, identity, isLastChild, childCount, parent) => {
    const occurrence: WorktreeOccurrence<Row> = {
      key: `${section.key}:${identity}`,
      row,
      owningSectionKey: owningSectionKeyOf?.(row),
      sectionKey: section.key,
      placement: section.placement,
      sectionPath: section.sectionPath,
      parent,
      depth: parent ? parent.depth + 1 : 0,
      childCount,
      isLastChild,
      showProjectName:
        parent !== undefined &&
        args.projectIdOf !== undefined &&
        args.projectIdOf(row) !== args.projectIdOf(parent.row)
    }
    // A natural occurrence wins over a pinned one of the same workspace.
    if (section.placement !== 'pinned' || !preferredByIdentity.has(identity)) {
      preferredByIdentity.set(identity, occurrence)
    }
    return occurrence
  }
  for (const section of sections) {
    const items = section.items
    if (items.length === 0) {
      bySection.set(section.key, EMPTY_OCCURRENCES)
      continue
    }
    const placed: PlacedSection<Row> = {
      key: section.key,
      items,
      sectionPath: section.revealPath ?? { key: section.key },
      placement: section.placement ?? 'natural'
    }
    bySection.set(
      section.key,
      parentByIdentity && hasLineageChild(items, parentByIdentity, identityOf)
        ? planLineageSection(placed, parentByIdentity, identityOf, place)
        : planFlatSection(placed, identityOf, place)
    )
  }
  return { sections, bySection, preferredByIdentity }
}

/** Collapse only removes occurrences; it never changes their parent or section. */
export function getExpandedWorktreeOccurrences<Row>(
  occurrences: readonly WorktreeOccurrence<Row>[],
  isCollapsed: (row: Row) => boolean
): WorktreeOccurrence<Row>[] {
  const result: WorktreeOccurrence<Row>[] = []
  let hiddenBelowDepth = Infinity
  for (const occurrence of occurrences) {
    if (occurrence.depth > hiddenBelowDepth) {
      continue
    }
    hiddenBelowDepth = Infinity
    result.push(occurrence)
    if (isCollapsed(occurrence.row)) {
      hiddenBelowDepth = occurrence.depth
    }
  }
  return result
}
