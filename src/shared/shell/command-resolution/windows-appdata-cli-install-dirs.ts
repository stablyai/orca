import { join, win32 } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../file-access/absolute-dir-override'

/** CLI shims under Windows' profile AppData, which folder redirection can move away from the home default. */
export function windowsAppDataCliInstallDirectories(
  homePath: string,
  includeRedirectedRoots = true
): string[] {
  const local = profileAppDataRoots(
    'LOCALAPPDATA',
    join(homePath, 'AppData', 'Local'),
    includeRedirectedRoots
  )
  const roaming = profileAppDataRoots(
    'APPDATA',
    join(homePath, 'AppData', 'Roaming'),
    includeRedirectedRoots
  )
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
function profileAppDataRoots(
  envKey: 'APPDATA' | 'LOCALAPPDATA',
  homeFallback: string,
  includeRedirectedRoots: boolean
): string[] {
  if (!includeRedirectedRoots) {
    return [homeFallback]
  }
  const override = resolveAbsoluteDirOverride(process.env[envKey], homeFallback, 'win32')
  const key = (dir: string): string =>
    win32
      .normalize(dir)
      .replace(/[\\/]+$/, '')
      .toLowerCase()
  return key(override) === key(homeFallback) ? [homeFallback] : [override, homeFallback]
}
