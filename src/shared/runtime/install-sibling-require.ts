import { createRequire } from 'node:module'
import { dirname, isAbsolute, join } from 'node:path'
import {
  isBunAotExecutable,
  isBunCompiledExecutable,
  isBunStandaloneRuntime
} from './bun-compiled-executable'
import { ORCA_APP_RESOURCES_PATH_ENV } from './desktop-bun-aot-runtime'

export { ORCA_APP_RESOURCES_PATH_ENV }

function compiledSiblingBaseDir(): string {
  const resourcesDir = process.env[ORCA_APP_RESOURCES_PATH_ENV]?.trim()
  if (resourcesDir && isAbsolute(resourcesDir)) {
    return resourcesDir
  }
  return dirname(process.execPath)
}

/** Directory containing staged siblings: the app resources/executable dir for a compiled Bun binary, else `fallbackDir`. */
export function installSiblingDir(fallbackDir: string): string {
  return isBunCompiledExecutable() ? compiledSiblingBaseDir() : fallbackDir
}

/** `createRequire` anchored at the physical install/resources dir in compiled Bun builds (never the baked build-host `__filename`). */
export function installSiblingRequire(fallbackFilename: string): NodeRequire {
  return createRequire(
    isBunCompiledExecutable() ? join(compiledSiblingBaseDir(), 'package.json') : fallbackFilename
  )
}

/** Deletes env vars case-insensitively on Windows (exact-key on POSIX). */
export function deleteEnvKeys(
  env: Record<string, string | undefined>,
  keys: readonly string[],
  platform: NodeJS.Platform = process.platform
): void {
  if (platform === 'win32') {
    const upper = new Set(keys.map((k) => k.toUpperCase()))
    for (const key of Object.keys(env)) {
      if (upper.has(key.toUpperCase())) {
        delete env[key]
      }
    }
    return
  }
  for (const key of keys) {
    delete env[key]
  }
}

/** Environment overrides required to run `process.execPath` as a plain JS interpreter (`-e` or script file). */
export function nodeModeEnv(
  baseEnv: Readonly<Record<string, string | undefined>> = {}
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...baseEnv }
  deleteEnvKeys(env, isBunAotExecutable() ? ['BUN_OPTIONS', 'BUN_BE_BUN'] : ['BUN_OPTIONS'])
  env.ELECTRON_RUN_AS_NODE = '1'
  if (isBunStandaloneRuntime() && !isBunAotExecutable()) {
    env.BUN_BE_BUN = '1'
  }
  return env
}
