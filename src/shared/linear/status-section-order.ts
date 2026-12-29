// Linear's display order. `position` only orders statuses that share a type.
const workflowTypes = [
  'triage',
  'backlog',
  'unstarted',
  'started',
  'completed',
  'canceled',
  'duplicate'
]
const workflowRank = new Map(workflowTypes.map((type, rank) => [type, rank]))

type OrderedState = { type: string; name?: string; position?: number | null }
type StatusSection = { issues: readonly { state: OrderedState }[] }

// Older hosts and cached issues carry no position: those sort last in their type.
function statePosition(state: OrderedState): number {
  return typeof state.position === 'number' && Number.isFinite(state.position)
    ? state.position
    : Infinity
}

export function compareLinearWorkflowStates(a: OrderedState, b: OrderedState): number {
  const rankDelta =
    (workflowRank.get(a.type) ?? workflowRank.size) -
    (workflowRank.get(b.type) ?? workflowRank.size)
  if (rankDelta !== 0) {
    return rankDelta
  }
  const aPosition = statePosition(a)
  const bPosition = statePosition(b)
  if (aPosition !== bPosition) {
    return aPosition - bPosition
  }
  if (aPosition === Infinity || a.name === undefined || b.name === undefined) {
    return 0
  }
  // Two teams can give different statuses the same position.
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
}

export function orderLinearStatusSections<T extends StatusSection>(sections: readonly T[]): T[] {
  const ranked = sections.map((section) => {
    // A status name shared by several teams can have different types and positions: use the earliest.
    let state: OrderedState = { type: '' }
    for (const issue of section.issues) {
      if (compareLinearWorkflowStates(issue.state, state) < 0) {
        state = issue.state
      }
    }
    return { section, state }
  })
  return ranked
    .sort((a, b) => compareLinearWorkflowStates(a.state, b.state))
    .map(({ section }) => section)
}
