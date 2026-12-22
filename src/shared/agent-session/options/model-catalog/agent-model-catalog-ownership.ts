export function independentAgentModelCatalog(agent: string): boolean {
  return agent === 'claude' || agent === 'codex'
}

/** Claude and Codex run at standard speed until Fast is picked; ACP agents keep each model's own default. */
export function unpickedFastModeIsOff(agent: string): boolean {
  return independentAgentModelCatalog(agent)
}

/** Live chats list only the current model's options; the session-free listing knows the rest. */
export function fillsLiveModelsFromCatalog(agent: string): boolean {
  return usesModelSpecificAcpEfforts(agent) || agent === 'cursor'
}

/** Its session-free listing can come back short (`agy models` on an eligibility hiccup) while its
 *  chats list the account's full catalog, so its catalog keeps rows this process saw listed. */
export function keepsRicherAgentModelListing(agent: string): boolean {
  return agent === 'antigravity'
}

export const EXPIRING_AGENT_MODEL_LISTING_TTL_MS = 15 * 60_000

/** OpenCode providers, Codex's account model list, and Pi (shimmed installs or extensions) can
 *  change their advertised models without touching watched local files, so their listings expire
 *  on a clock. opencode2 is the same CLI under its 2.x alias. */
export function expiresAgentModelListing(agent: string): boolean {
  return agent === 'opencode' || agent === 'opencode2' || agent === 'codex' || agent === 'pi'
}

/** Claude's account can gain models with no local change. Its list never expires for readers; a user
 *  opening a model picker re-lists one past the TTL above in the background. */
export function relistsOldModelsOnPickerOpen(agent: string): boolean {
  return agent === 'claude'
}

export function usesModelSpecificAcpEfforts(agent: string): boolean {
  return (
    agent === 'opencode' ||
    agent === 'opencode2' ||
    agent === 'omp' ||
    agent === 'kilo' ||
    agent === 'dsh' ||
    agent === 'devin' ||
    agent === 'kimi' ||
    agent === 'copilot' ||
    agent === 'goose'
  )
}

/** Its listing's efforts stay unconfirmed until a chat runs the model, so a send refuses one the
 *  model lacks rather than running at the agent's default. */
export function confirmsListedEffortAtSend(agent: string): boolean {
  return agent === 'kiro' || agent === 'dsh'
}

export function usesInstalledAgentModelCatalog(agent: string, coherentCatalog?: boolean): boolean {
  return coherentCatalog === true && independentAgentModelCatalog(agent)
}
