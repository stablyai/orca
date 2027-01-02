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

/** Every finished listing says which context sizes at least its opened model offers, none included,
 *  so a saved list without any comes from an older build. */
export function listsModelContextWindows(agent: string): boolean {
  return agent === 'grok' || agent === 'cursor' || learnsContextWindowsByModel(agent)
}

/** A session names context sizes only for the model it runs. */
export function learnsContextWindowsByModel(agent: string): boolean {
  return agent === 'copilot' || agent === 'codebuddy'
}

/** Whether looking this one model up would add to what its row says. */
export function modelMenuUnknown(
  agent: string,
  row: { effortsKnown?: false; contextWindows?: readonly unknown[] }
): boolean {
  return (
    row.effortsKnown === false ||
    (learnsContextWindowsByModel(agent) && row.contextWindows === undefined)
  )
}

export const EXPIRING_AGENT_MODEL_LISTING_TTL_MS = 15 * 60_000

/** OpenCode providers, Claude's, Codex's and Grok's account model lists, and Pi (shimmed installs or
 *  extensions) can change their advertised models without touching watched local files, so their
 *  listings expire on a clock. opencode2 is the same CLI under its 2.x alias. */
export function expiresAgentModelListing(agent: string): boolean {
  return (
    agent === 'opencode' ||
    agent === 'opencode2' ||
    agent === 'claude' ||
    agent === 'codex' ||
    agent === 'grok' ||
    agent === 'pi' ||
    agent === 'zcode'
  )
}

/** Its CLI listing says which models the asking workspace's own config leaves out (OMP's enabledModels). */
export function scopesListedModelsByWorkspace(agent: string): boolean {
  return agent === 'omp'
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

/** Custom providers name their own levels. Only the selected model's live menu can validate one. */
export function requiresLiveEffortOption(agent: string): boolean {
  return agent === 'minimax-code'
}

export function usesInstalledAgentModelCatalog(agent: string, coherentCatalog?: boolean): boolean {
  return coherentCatalog === true && independentAgentModelCatalog(agent)
}
