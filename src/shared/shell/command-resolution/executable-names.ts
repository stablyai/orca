import { win32 } from 'node:path'

export function getExecutableNames(platform: NodeJS.Platform, commandName: string): string[] {
  if (platform === 'win32') {
    return [`${commandName}.cmd`, `${commandName}.exe`, `${commandName}.bat`, commandName]
  }

  return [commandName]
}

/** VS Code's `copilot` stand-in: it runs the real CLI from elsewhere on PATH, or only offers to install one. */
export function isVsCodeCopilotShim(platform: NodeJS.Platform, candidate: string): boolean {
  return platform === 'win32' && /[\\/]copilot-shim[\\/]copilot(\.\w+)?$/i.test(candidate)
}

export function isWindowsExtensionlessPath(platform: NodeJS.Platform, candidate: string): boolean {
  if (platform !== 'win32' || candidate.endsWith('\\') || candidate.endsWith('/')) {
    return false
  }
  const { base, ext } = win32.parse(candidate)
  return base !== '' && base !== '.' && base !== '..' && ext === ''
}

export function absoluteOverrideCandidates(
  platform: NodeJS.Platform,
  command: string,
  expanded: string
): string[] {
  if (
    !isWindowsExtensionlessPath(platform, command) ||
    !isWindowsExtensionlessPath(platform, expanded)
  ) {
    return [expanded]
  }
  return getExecutableNames(platform, expanded)
}

/** Whether a command found by this name needs the {@link isAntigravityIdeLauncher} check. */
export const mayBeAntigravityIde = (platform: NodeJS.Platform, commandName: string): boolean =>
  platform === 'darwin' && commandName === 'agy'

/** The IDE links its own launcher as `agy`; run with any arguments, it opens a window (#87506). */
export const isAntigravityIdeLauncher = (realPath: string): boolean =>
  /\.app\/Contents\/Resources\/app\/bin\/antigravity[^/]*$/.test(realPath)

// Extensionless commands cannot spawn on Windows; .cmd/.bat use Orca's shim handling.
export function isSpawnableCommand(platform: NodeJS.Platform, command: string): boolean {
  return platform !== 'win32' || /\.(exe|com|cmd|bat)$/i.test(command)
}
