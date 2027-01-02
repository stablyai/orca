/** Whether `commands` are the steps `setup` was joined from. An edited script no longer has steps. */
export function areDevcontainerSetupSteps(
  commands: unknown,
  setup: string | undefined
): commands is string[] {
  return (
    Array.isArray(commands) &&
    commands.length > 0 &&
    commands.every((command) => typeof command === 'string' && command.trim()) &&
    commands.join('\n') === setup
  )
}
