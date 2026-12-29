export type AgentTeamsRpcResults = {
  /** Older hosts omit `envToDelete`. */
  'agentTeams.prepareLaunch': { launch: { env: Record<string, string>; envToDelete?: string[] } }
  'agentTeams.tmuxCompat': {
    tmux: { ok: boolean; stdout: string; stderr: string; exitCode: number }
  }
}
