type SmartWorkspaceCommandRowKind =
  | 'use-name'
  | 'create-branch'
  | 'github'
  | 'gitlab'
  | 'gitea'
  | 'branch'
  | 'linear'
  | 'jira'
  | 'jira-account'

type SmartWorkspaceCommandRow = {
  kind: SmartWorkspaceCommandRowKind
  value: string
  item?: { number: number }
}

export type SmartWorkspaceSourceIntent = 'github' | 'gitlab' | 'linear' | 'jira' | null

export function resolveSmartWorkspaceCommandValue({
  currentValue,
  rows,
  isQueryStale,
  githubNumber = null,
  sourceIntent
}: {
  currentValue: string
  rows: readonly SmartWorkspaceCommandRow[]
  isQueryStale: boolean
  githubNumber?: number | null
  sourceIntent: SmartWorkspaceSourceIntent
}): string {
  if (rows.length === 0) {
    return currentValue
  }

  // Keep selection stable while live text leads debounced results, avoiding highlight changes on each keystroke.
  if (isQueryStale) {
    const typedTextRow = rows.find((row) => row.kind === 'use-name' || row.kind === 'create-branch')
    if (typedTextRow) {
      return typedTextRow.value
    }
    return rows.some((row) => row.value === currentValue) ? currentValue : (rows[0]?.value ?? '')
  }

  if (sourceIntent === 'github') {
    let firstGitHubValue: string | undefined
    for (const row of rows) {
      if (row.kind !== 'github') {
        continue
      }
      firstGitHubValue ??= row.value
      if (
        githubNumber === null ||
        (row.value === currentValue && row.item?.number === githubNumber)
      ) {
        return row.value
      }
    }
    if (firstGitHubValue !== undefined) {
      return firstGitHubValue
    }
  } else if (sourceIntent === 'gitlab') {
    const gitlabRow = rows.find((row) => row.kind === 'gitlab')
    if (gitlabRow) {
      return gitlabRow.value
    }
  } else if (sourceIntent === 'linear') {
    const linearRow = rows.find((row) => row.kind === 'linear')
    if (linearRow) {
      return linearRow.value
    }
  } else if (sourceIntent === 'jira') {
    const jiraRow = rows.find((row) => row.kind === 'jira')
    if (jiraRow) {
      return jiraRow.value
    }
  }

  return rows.some((row) => row.value === currentValue) ? currentValue : rows[0].value
}
