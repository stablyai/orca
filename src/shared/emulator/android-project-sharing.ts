export type AndroidProjectContext = { workspace: string; project?: string }
export type AndroidProjectRule =
  | { mode: 'hidden' }
  | { mode: 'paired' }
  | { mode: 'projects'; projects: string[] }
  | { mode: 'workspaces'; workspaces: { peer: string; workspace: string }[] }

export function offersAndroidDevice(
  rule: AndroidProjectRule | undefined,
  context: AndroidProjectContext,
  peer: string,
  hostProjects: ReadonlySet<string>
): boolean {
  if (rule?.mode === 'paired') {
    return true
  }
  if (rule?.mode === 'hidden') {
    return false
  }
  if (rule?.mode === 'workspaces') {
    return rule.workspaces.some(
      (grant) => grant.peer === peer && grant.workspace === context.workspace
    )
  }
  return (
    !!context.project &&
    (rule ? rule.projects.includes(context.project) : hostProjects.has(context.project))
  )
}

export type EmulatorSharingSettings = {
  discoverPairedEmulators?: boolean
  autoShareProjectEmulators?: boolean
  androidProjectDevices?: Record<string, AndroidProjectRule>
}
