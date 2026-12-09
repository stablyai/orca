/** Publication grants conversation replies, not the private Bot's files or tools. */
export function botA2aExecutionSupported(agent: string): boolean {
  return agent === 'claude' || agent === 'pi'
}
