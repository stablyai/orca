// A workspace holds at most one floating group; the rest form its main layout.

type MarkedGroup = { id: string; floating?: true }

export function floatingGroupIdOf(groups: readonly MarkedGroup[] | undefined): string | null {
  return groups?.find((group) => group.floating === true)?.id ?? null
}

export function firstMainGroupId(groups: readonly MarkedGroup[] | undefined): string | null {
  return groups?.find((group) => group.floating !== true)?.id ?? null
}

/** Whether emptying `group` removes it: the last main group stays while the floating one lives. */
export function removesEmptiedGroup(
  group: MarkedGroup,
  groupsWithIt: readonly MarkedGroup[]
): boolean {
  return (
    group.floating === true || groupsWithIt.filter((entry) => entry.floating !== true).length > 1
  )
}
