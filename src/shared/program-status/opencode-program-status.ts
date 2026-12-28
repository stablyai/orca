/** OpenCode's OSC 7501 report can describe another session sharing the folder, not the pane's own. */
export function isOpenCodeAgent(agentType: string | undefined): boolean {
  return agentType === 'opencode' || agentType === 'opencode2'
}
