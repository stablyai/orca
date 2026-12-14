import { createHash } from 'node:crypto'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { isRunnableCommandAsync } from './cli-fs-reads'

export type VersionManagerKind = 'mise' | 'asdf' | 'volta' | 'proto' | 'nodenv' | 'pyenv'
export type ShimRoot = { manager: VersionManagerKind; dir: string; key: string }
export const SAFE_BASENAME_RE = /^[A-Za-z0-9._+@][A-Za-z0-9._+@-]{0,127}$/
export const VOLTA_OWN_BINS = new Set(['volta', 'volta-shim', 'volta-migrate'])
export const NO_SHIM_AUTO_INSTALL_ENV: Readonly<Record<string, string>> = {
  MISE_AUTO_INSTALL: '0',
  MISE_EXEC_AUTO_INSTALL: '0',
  MISE_NOT_FOUND_AUTO_INSTALL: '0',
  MISE_OFFLINE: '1',
  AQUA_DISABLE_LAZY_INSTALL: 'true',
  PROTO_AUTO_INSTALL: 'false'
}
export const DEFINITIVE_INACTIVE_RE: Record<VersionManagerKind, RegExp> = {
  mise: /not currently active|is not installed|not found/i,
  asdf: /command not found|no version is set|no preset version|not installed|no such command|unknown command/i,
  volta: /could not locate executable|not found|not available|no version/i,
  nodenv: /command not found|not installed|is not installed/i,
  pyenv: /command not found|not installed|is not installed/i,
  proto: /not installed|not configured|no version|failed to locate|unable to find/i
}
const HEAD_RE: Record<Exclude<VersionManagerKind, 'proto'>, RegExp> = {
  mise: /\bmise\b/i,
  asdf: /\basdf\s+exec\b|asdf-plugin:/i,
  nodenv: /\bnodenv\b|NODENV_ROOT/i,
  pyenv: /\bpyenv\b|PYENV_ROOT/i,
  volta: /\bvolta-shim\b/i
}
const ENV_KEYS =
  'PATH PATHEXT HOME USERPROFILE LOCALAPPDATA XDG_DATA_HOME XDG_CONFIG_HOME MISE_SHIMS_DIR MISE_DATA_DIR MISE_CONFIG_DIR MISE_GLOBAL_CONFIG_FILE MISE_ENV MISE_SHIMS_FALLBACK_TO_INSTALLED ASDF_DATA_DIR ASDF_DIR ASDF_DEFAULT_TOOL_VERSIONS_FILENAME VOLTA_HOME PROTO_HOME NODENV_ROOT NODENV_VERSION PYENV_ROOT PYENV_VERSION PYENV_HOME PYENV'.split(
    ' '
  )
const BIN_ENV: Record<VersionManagerKind, string> = {
  mise: '',
  volta: 'VOLTA_HOME',
  asdf: 'ASDF_DIR',
  proto: 'PROTO_HOME',
  nodenv: 'NODENV_ROOT',
  pyenv: 'PYENV_ROOT'
}
const POSIX_SPECS =
  'mise:MISE_SHIMS_DIR: mise:MISE_DATA_DIR:shims mise:XDG_DATA_HOME:mise/shims mise:HOME:.local/share/mise/shims mise:HOME:.mise/shims asdf:ASDF_DATA_DIR:shims asdf:HOME:.asdf/shims volta:VOLTA_HOME:bin volta:HOME:.volta/bin proto:PROTO_HOME:shims proto:HOME:.proto/shims nodenv:NODENV_ROOT:shims nodenv:HOME:.nodenv/shims pyenv:PYENV_ROOT:shims pyenv:HOME:.pyenv/shims'.split(
    ' '
  )
const WIN_SPECS =
  'mise:LAD:mise/shims mise:HOME:AppData/Local/mise/shims volta:LAD:Volta/bin volta:HOME:AppData/Local/Volta/bin pyenv:PYENV_HOME:shims pyenv:PYENV:shims pyenv:HOME:.pyenv/pyenv-win/shims pyenv:LAD:Programs/pyenv-win/shims'.split(
    ' '
  )

export const readEnvValue = (env: NodeJS.ProcessEnv, key: string, isWin: boolean) =>
  env[key] !== undefined || !isWin
    ? env[key]
    : Object.entries(env).find(([k]) => k.toLowerCase() === key.toLowerCase())?.[1]
export const normalizeShimDir = (dir: string, isWin: boolean) => {
  const s = (isWin ? path.win32 : path.posix)
    .normalize(dir.trim())
    .replace(isWin ? /(?<!^[A-Za-z]:)[\\/]+$/ : /(?<!^)\/+$/, '')
  return isWin ? s.toLowerCase() : s
}
export const isTruthyEnvFlag = (v: string | undefined) =>
  Boolean(v && /^(?:1|true|yes)$/i.test(v.trim()))
export const nonEmptyLines = (t: string) =>
  t
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)

export function stripRecognizedExecutableSuffix(
  name: string,
  isWin: boolean,
  env: NodeJS.ProcessEnv
) {
  if (!isWin) {
    return name
  }
  const exts = (readEnvValue(env, 'PATHEXT', true) ?? '')
    .split(';')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.startsWith('.') && s.length > 1)
  const lower = name.toLowerCase()
  const ext = [...new Set([...exts, '.exe', '.cmd', '.bat', '.com', '.ps1'])].find(
    (e) => lower.endsWith(e) && name.length > e.length
  )
  return ext ? name.slice(0, -ext.length) : name
}

export function getVersionManagerShimRoots(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  home: string
): ShimRoot[] {
  const isWin = platform === 'win32'
  const api = isWin ? path.win32 : path.posix
  const roots: ShimRoot[] = []
  const seen = new Set<string>()
  for (const spec of isWin ? [...POSIX_SPECS, ...WIN_SPECS] : POSIX_SPECS) {
    const [manager, src, sub] = spec.split(':') as [VersionManagerKind, string, string]
    const base =
      src === 'HOME' ? home : readEnvValue(env, src === 'LAD' ? 'LOCALAPPDATA' : src, isWin)
    if (!base?.trim()) {
      continue
    }
    const dir = sub ? api.join(base, ...sub.split('/')) : base
    const key = normalizeShimDir(dir, isWin)
    if (!seen.has(key)) {
      seen.add(key)
      roots.push({ manager, dir, key })
    }
  }
  return roots
}

export function hasVersionManagerShimDirectory(
  dirs: readonly string[],
  options: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; homePath?: string } = {}
): boolean {
  const platform = options.platform ?? process.platform
  const isWin = platform === 'win32'
  const env = options.env ?? process.env
  const home =
    options.homePath ??
    readEnvValue(env, 'HOME', isWin) ??
    (isWin ? readEnvValue(env, 'USERPROFILE', true) : undefined) ??
    homedir()
  const keys = new Set(getVersionManagerShimRoots(platform, env, home).map((r) => r.key))
  return dirs.some((d) => d.trim() && keys.has(normalizeShimDir(d, isWin)))
}

export function computeShimEnvDigest(env: NodeJS.ProcessEnv, isWin: boolean): string {
  const hash = createHash('sha256')
  const extra = Object.keys(env)
    .filter((k) => /^(?:MISE|ASDF)_[A-Z0-9_]+_VERSION$/i.test(k))
    .sort()
  for (const key of [...ENV_KEYS, ...extra]) {
    const val = readEnvValue(env, key, isWin)
    if (val !== undefined) {
      hash.update(`${key}=${val}\0`)
    }
  }
  return hash.digest('hex').slice(0, 16)
}

export async function inspectLocalVersionManagerShim(
  candidatePath: string,
  root: ShimRoot,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv
): Promise<{ confirmed: boolean; managerExecutable?: string; protoToolId?: string }> {
  const isWin = platform === 'win32'
  const api = isWin ? path.win32 : path.posix
  const stats = await lstat(candidatePath).catch(() => null)
  if (!stats) {
    return { confirmed: false }
  }
  if (stats.isSymbolicLink()) {
    const target = await realpath(candidatePath).catch(() => null)
    const base = target
      ? stripRecognizedExecutableSuffix(api.basename(target), isWin, env).toLowerCase()
      : ''
    if (root.manager === 'mise' && (base === 'mise' || base === 'mise-shim')) {
      return {
        confirmed: true,
        managerExecutable: base === 'mise' ? (target ?? undefined) : undefined
      }
    }
    if (root.manager === 'volta' && base === 'volta-shim') {
      return { confirmed: true }
    }
  }
  if (root.manager === 'volta' && stats.ino > 0) {
    const s = await lstat(api.join(root.dir, isWin ? 'volta-shim.exe' : 'volta-shim')).catch(
      () => null
    )
    if (s?.ino === stats.ino) {
      return { confirmed: true }
    }
  }
  const h = await open(candidatePath, 'r').catch(() => null)
  const buf = Buffer.allocUnsafe(512)
  const r = h
    ? await h
        .read(buf, 0, 512, 0)
        .finally(() => h.close().catch(() => undefined))
        .catch(() => null)
    : null
  const slice = r ? buf.subarray(0, r.bytesRead) : null
  if (!slice || slice.includes(0)) {
    return { confirmed: false }
  }
  const head = slice.toString('utf8')
  if (root.manager !== 'proto') {
    return { confirmed: HEAD_RE[root.manager].test(head) }
  }
  const m = /\bproto(?:\.exe)?\s+run\s+["']?([A-Za-z0-9._+@-]+)["']?/i.exec(head)
  return m?.[1] && SAFE_BASENAME_RE.test(m[1])
    ? { confirmed: true, protoToolId: m[1] }
    : { confirmed: false }
}

export async function resolveVersionManagerExecutable(
  manager: VersionManagerKind,
  verifiedTarget: string | undefined,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  home: string,
  shimRootKeys: ReadonlySet<string>
): Promise<string | null> {
  if (verifiedTarget) {
    return verifiedTarget
  }
  const isWin = platform === 'win32'
  const api = isWin ? path.win32 : path.posix
  const names = !isWin
    ? [manager]
    : manager === 'pyenv'
      ? ['pyenv.bat', 'pyenv.cmd', 'pyenv.exe']
      : [`${manager}.exe`, `${manager}.cmd`, `${manager}.bat`]
  const pathDirs = (readEnvValue(env, 'PATH', isWin) ?? '')
    .split(isWin ? ';' : ':')
    .map((s) => s.trim().replace(/^"(.*)"$/, '$1'))
    .filter((s) => s && api.isAbsolute(s) && !shimRootKeys.has(normalizeShimDir(s, isWin)))
  const envBase = BIN_ENV[manager] ? readEnvValue(env, BIN_ENV[manager], isWin) : undefined
  const lad = isWin ? readEnvValue(env, 'LOCALAPPDATA', true) : undefined
  const extraDirs = [
    envBase && api.join(envBase, 'bin'),
    home && api.join(home, manager === 'mise' ? '.local' : `.${manager}`, 'bin'),
    isWin && home && manager === 'pyenv' && api.join(home, '.pyenv', 'pyenv-win', 'bin'),
    lad &&
      (manager === 'mise' || manager === 'volta') &&
      api.join(lad, manager === 'volta' ? 'Volta' : 'mise', 'bin'),
    ...(!isWin ? ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'] : [])
  ].filter((d): d is string => Boolean(d))
  for (const dir of new Set([...pathDirs, ...extraDirs])) {
    for (const name of names) {
      const candidate = api.join(dir, name)
      if (await isRunnableCommandAsync(platform, candidate)) {
        return candidate
      }
    }
  }
  return null
}

export function createBoundedTtlCache<V>(maxEntries: number, defaultTtlMs: number) {
  const map = new Map<string, { promise: Promise<V>; expiresAt: number }>()
  let epoch = 0
  return {
    clear: () => ((epoch += 1), map.clear()),
    getOrCompute<T extends V>(key: string, compute: () => Promise<{ value: T; ttlMs: number }>) {
      const existing = map.get(key)
      if (existing && existing.expiresAt > Date.now()) {
        return existing.promise as Promise<T>
      }
      map.delete(key)
      const myEpoch = epoch
      const entry = {
        expiresAt: Date.now() + defaultTtlMs,
        promise: compute().then(({ value, ttlMs }) => {
          if (map.get(key) === entry) {
            entry.expiresAt = epoch === myEpoch ? Date.now() + ttlMs : 0
          }
          return value
        })
      }
      if (map.size >= maxEntries) {
        map.delete(map.keys().next().value!)
      }
      map.set(key, entry)
      return entry.promise as Promise<T>
    }
  }
}

export async function collectRunnableNamesInDirs(
  dirs: readonly string[],
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv
): Promise<Set<string>> {
  const isWin = platform === 'win32'
  const api = isWin ? path.win32 : path.posix
  const names = new Set<string>()
  await Promise.all(
    dirs.map(async (dir) => {
      for (const entry of await readdir(dir).catch(() => [])) {
        if (await isRunnableCommandAsync(platform, api.join(dir, entry))) {
          const s = stripRecognizedExecutableSuffix(entry, isWin, env)
          names.add(isWin ? s.toLowerCase() : s).add(isWin ? entry.toLowerCase() : entry)
        }
      }
    })
  )
  return names
}
