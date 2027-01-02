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
type StatusSection = { issues: readonly { state: OrderedState }[]; state?: OrderedState }

// Older hosts and cached issues carry no position.
function statePosition(state: OrderedState): number {
  return typeof state.position === 'number' && Number.isFinite(state.position)
    ? state.position
    : Infinity
}

function typeRank(state: OrderedState): number {
  return workflowRank.get(state.type) ?? workflowRank.size
}

export function compareLinearWorkflowStates(a: OrderedState, b: OrderedState): number {
  const rankDelta = typeRank(a) - typeRank(b)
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
    let state: OrderedState =
      section.issues.length === 0 ? (section.state ?? { type: '' }) : { type: '' }
    for (const issue of section.issues) {
      if (compareLinearWorkflowStates(issue.state, state) < 0) {
        state = issue.state
      }
    }
    return { section, state }
  })
  // A status edited locally can have a position while an older host's issues have none.
  // Positions then order nothing in that type, so one section cannot jump ahead of the rest.
  const partlyPositioned = new Set(
    ranked
      .filter(({ state }) => statePosition(state) === Infinity)
      .map(({ state }) => typeRank(state))
  )
  return ranked
    .sort((a, b) =>
      partlyPositioned.has(typeRank(a.state)) || partlyPositioned.has(typeRank(b.state))
        ? typeRank(a.state) - typeRank(b.state)
        : compareLinearWorkflowStates(a.state, b.state)
    )
    .map(({ section }) => section)
}
