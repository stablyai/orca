/** Agent Teams runs Claude's binary, so it shares Claude's model and option catalogs. */
export function optionCatalogAgent<T extends string>(agent: T): T | 'claude' {
  return agent === 'claude-agent-teams' ? 'claude' : agent
}
