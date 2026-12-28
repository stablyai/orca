const workflowTypes = ['triage', 'backlog', 'unstarted', 'started', 'completed', 'canceled']
const workflowRank = new Map(workflowTypes.map((type, rank) => [type, rank]))

type StatusSection = { issues: readonly { state: { type: string } }[] }

export function orderLinearStatusSections<T extends StatusSection>(sections: readonly T[]): T[] {
  const ranked = sections.map((section) => {
    // A status name shared by several teams can represent different workflow types.
    let rank = workflowRank.size
    for (const issue of section.issues) {
      rank = Math.min(rank, workflowRank.get(issue.state.type) ?? workflowRank.size)
    }
    return { section, rank }
  })
  return ranked.sort((a, b) => a.rank - b.rank).map(({ section }) => section)
}
