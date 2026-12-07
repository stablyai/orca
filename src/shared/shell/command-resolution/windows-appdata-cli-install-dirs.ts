import { join } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../file-access/absolute-dir-override'

/** CLI shims under Windows' profile AppData, which folder redirection can move away from the home default. */
export function windowsAppDataCliInstallDirectories(homePath: string): string[] {
  const local = profileAppDataRoots('LOCALAPPDATA', join(homePath, 'AppData', 'Local'))
  const roaming = profileAppDataRoots('APPDATA', join(homePath, 'AppData', 'Roaming'))
  return [
    // Codex, Antigravity and Qwen Code's official installers.
    ...local.flatMap((root) => [
      join(root, 'Programs', 'OpenAI', 'Codex', 'bin'),
      join(root, 'agy', 'bin'),
      join(root, 'qwen-code', 'bin')
    ]),
    // Global npm, pnpm and Yarn shims.
    ...roaming.map((root) => join(root, 'npm')),
    ...local.flatMap((root) => [join(root, 'pnpm'), join(root, 'Yarn', 'bin')])
  ]
}

/** A redirectable profile folder's env root, then the home default it falls back to. */
function profileAppDataRoots(envKey: 'APPDATA' | 'LOCALAPPDATA', homeFallback: string): string[] {
  const override = resolveAbsoluteDirOverride(process.env[envKey], homeFallback, 'win32')
  return override === homeFallback ? [homeFallback] : [override, homeFallback]
}
