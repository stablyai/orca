import { createHash } from 'node:crypto'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { isRunnableCommandAsync } from './cli-fs-reads'
export type VersionManagerKind = 'mise' | 'asdf' | 'volta' | 'proto' | 'nodenv' | 'pyenv'
export type ShimRoot = { manager: VersionManagerKind; dir: string; key: string }
export type ShimInspection = {
  confirmed: boolean
  managerExecutable?: string
  protoToolId?: string
}
export const SAFE_BASENAME_RE = /^[A-Za-z0-9._+@][A-Za-z0-9._+@-]{0,127}$/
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
  asdf: /command not found|no versions? (?:is )?set|no preset version|not installed|no such command|unknown command|no \S+ executable found/i,
  volta: /could not locate executable|not found|not available|no version/i,
  nodenv: /command not found|not installed|is not installed/i,
  pyenv: /command not found|not installed|is not installed/i,
  proto: /not installed|not configured|no version|failed to locate|unable to find/i
}
const HEAD_RE: Record<Exclude<VersionManagerKind, 'proto'>, RegExp> = {
  mise: /\bmise(?:\.exe)?["']?\s+(?:exec|x)\b|mise(?:\s+generated)?\s+shim/i,
  asdf: /\basdf\s+exec\b|asdf-plugin:/i,
  nodenv: /\bnodenv\b|NODENV_ROOT/i,
  pyenv: /\bpyenv\b|PYENV_ROOT/i,
  volta: /\bvolta-shim\b/i
}
export const SHIM_ENV_KEYS =
  'PATH PATHEXT HOME USERPROFILE LOCALAPPDATA XDG_DATA_HOME XDG_CONFIG_HOME MISE_SHIMS_DIR MISE_DATA_DIR MISE_CONFIG_DIR MISE_GLOBAL_CONFIG_FILE MISE_ENV MISE_SHIMS_FALLBACK_TO_INSTALLED ASDF_DATA_DIR ASDF_DIR ASDF_DEFAULT_TOOL_VERSIONS_FILENAME VOLTA_HOME PROTO_HOME NODENV_ROOT NODENV_VERSION PYENV_ROOT PYENV_VERSION PYENV_HOME PYENV'.split(
    ' '
  )
const isManager = (s: string): s is VersionManagerKind => s in DEFINITIVE_INACTIVE_RE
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
export const normalizeShimDir = (dir: string, isWin: boolean): string => {
  const s = isWin
    ? dir
        .trim()
        .replace(/^"(.*)"$/, '$1')
        .trim()
    : dir
  const norm = (isWin ? path.win32 : path.posix)
    .normalize(s)
    .replace(isWin ? /(?<!^[A-Za-z]:)[\\/]+$/ : /(?<!^)\/+$/, '')
  return isWin ? norm.toLowerCase() : norm
}
export const isTruthyEnvFlag = (v?: string) => Boolean(v && /^(?:1|true|yes)$/i.test(v.trim()))
export const nonEmptyLines = (t: string) =>
  t
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
export const resolveShimHome = (
  env: NodeJS.ProcessEnv,
  isWin: boolean,
  home?: string,
  noOs = false
) =>
  home ??
  // Version managers resolve the Windows home from USERPROFILE; Git Bash may export a POSIX HOME.
  ((isWin ? readEnvValue(env, 'USERPROFILE', true) : undefined) ||
    readEnvValue(env, 'HOME', isWin) ||
    (noOs ? '' : homedir()))
export function stripExeSuffix(name: string, isWin: boolean, env: NodeJS.ProcessEnv): string {
  if (!isWin) {
    return name
  }
  const low = name.toLowerCase()
  const exts = (readEnvValue(env, 'PATHEXT', true) ?? '').toLowerCase().split(';')
  const hit = [...exts, '.exe', '.cmd', '.bat', '.com', '.ps1'].find(
    (e) => e.startsWith('.') && e.length > 1 && low.endsWith(e) && name.length > e.length
  )
  return hit ? name.slice(0, -hit.length) : name
}
export function getVersionManagerShimRoots(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  home: string
): ShimRoot[] {
  const isWin = platform === 'win32'
  const api = isWin ? path.win32 : path.posix
  const byKey = new Map<string, ShimRoot>()
  for (const spec of isWin ? [...POSIX_SPECS, ...WIN_SPECS] : POSIX_SPECS) {
    const [manager, src, sub] = spec.split(':')
    const base =
      src === 'HOME' ? home : readEnvValue(env, src === 'LAD' ? 'LOCALAPPDATA' : src, isWin)
    if (isManager(manager) && base?.trim()) {
      const dir = sub ? api.join(base, ...sub.split('/')) : base
      const key = normalizeShimDir(dir, isWin)
      if (!byKey.has(key)) {
        byKey.set(key, { manager, dir, key })
      }
    }
  }
  return [...byKey.values()]
}
export function hasVersionManagerShimDirectory(
  dirs: readonly string[],
  opts: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; homePath?: string } = {}
): boolean {
  const p = opts.platform ?? process.platform
  const isWin = p === 'win32'
  const env = opts.env ?? process.env
  const keys = new Set(
    getVersionManagerShimRoots(p, env, resolveShimHome(env, isWin, opts.homePath)).map((r) => r.key)
  )
  return dirs.some((d) => d.trim() && keys.has(normalizeShimDir(d, isWin)))
}
export function computeShimEnvDigest(env: NodeJS.ProcessEnv, isWin: boolean): string {
  const hash = createHash('sha256')
  const extra = Object.keys(env).filter((k) => /^(?:MISE|ASDF)_[A-Z0-9_]+_VERSION$/i.test(k))
  for (const key of [...SHIM_ENV_KEYS, ...extra.sort()]) {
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
  isWin: boolean,
  env: NodeJS.ProcessEnv
): Promise<ShimInspection> {
  const api = isWin ? path.win32 : path.posix
  const stats = await lstat(candidatePath).catch(() => null)
  if (!stats) {
    return { confirmed: false }
  }
  if (stats.isSymbolicLink()) {
    const target = await realpath(candidatePath).catch(() => null)
    const base = target ? stripExeSuffix(api.basename(target), isWin, env).toLowerCase() : ''
    if (root.manager === 'mise' && (base === 'mise' || base === 'mise-shim')) {
      const exe = base === 'mise' ? (target ?? undefined) : undefined
      return { confirmed: true, managerExecutable: exe }
    }
    if (root.manager === 'volta' && base === 'volta-shim') {
      return { confirmed: true }
    }
  }
  if (root.manager === 'volta' && stats.ino > 0) {
    const shim = api.join(root.dir, isWin ? 'volta-shim.exe' : 'volta-shim')
    if ((await lstat(shim).catch(() => null))?.ino === stats.ino) {
      return { confirmed: true }
    }
  }
  const h = await open(candidatePath, 'r').catch(() => null)
  const buf = Buffer.allocUnsafe(512)
  const r = h ? await h.read(buf, 0, 512, 0).catch(() => null) : null
  await h?.close().catch(() => undefined)
  const slice = r ? buf.subarray(0, r.bytesRead) : null
  if (!slice || slice.includes(0)) {
    return { confirmed: false }
  }
  const head = slice.toString('utf8')
  if (root.manager !== 'proto') {
    return { confirmed: HEAD_RE[root.manager].test(head) }
  }
  const id = /\bproto(?:\.exe)?["']?\s+run\s+["']?([A-Za-z0-9._+@-]+)["']?/i.exec(head)?.[1]
  return id && SAFE_BASENAME_RE.test(id)
    ? { confirmed: true, protoToolId: id }
    : { confirmed: false }
}
export async function resolveVersionManagerExecutable(
  mgr: VersionManagerKind,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  home: string,
  shimKeys: ReadonlySet<string>
): Promise<string | null> {
  const isWin = platform === 'win32'
  const api = isWin ? path.win32 : path.posix
  const names = !isWin
    ? [mgr]
    : mgr === 'pyenv'
      ? ['pyenv.bat', 'pyenv.cmd', 'pyenv.exe']
      : [`${mgr}.exe`, `${mgr}.cmd`, `${mgr}.bat`]
  const envKey =
    mgr === 'mise'
      ? ''
      : mgr === 'asdf'
        ? 'ASDF_DIR'
        : `${mgr.toUpperCase()}_${mgr.endsWith('env') ? 'ROOT' : 'HOME'}`
  const envBase = envKey ? readEnvValue(env, envKey, isWin) : undefined
  const lad = isWin ? readEnvValue(env, 'LOCALAPPDATA', true) : undefined
  const pathDirs = (readEnvValue(env, 'PATH', isWin) ?? '')
    .split(isWin ? ';' : ':')
    .map((s) => s.trim().replace(/^"(.*)"$/, '$1'))
    .filter((s) => s && api.isAbsolute(s) && !shimKeys.has(normalizeShimDir(s, isWin)))
  const ladDir =
    lad &&
    (mgr === 'mise' || mgr === 'volta') &&
    api.join(lad, mgr === 'volta' ? 'Volta' : 'mise', 'bin')
  const extra = [
    envBase && api.join(envBase, 'bin'),
    home && api.join(home, mgr === 'mise' ? '.local' : `.${mgr}`, 'bin'),
    isWin && home && mgr === 'pyenv' && api.join(home, '.pyenv', 'pyenv-win', 'bin'),
    ladDir,
    ...(!isWin ? ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'] : [])
  ].filter((d): d is string => Boolean(d))
  for (const dir of new Set([...pathDirs, ...extra])) {
    for (const name of names) {
      const candidate = api.join(dir, name)
      if (await isRunnableCommandAsync(platform, candidate)) {
        return candidate
      }
    }
  }
  return null
}
export async function collectRunnableNamesInDirs(
  dirs: readonly string[],
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv
) {
  const isWin = platform === 'win32'
  const api = isWin ? path.win32 : path.posix
  const names = new Set<string>()
  let complete = true
  await Promise.all(
    dirs.map(async (dir) => {
      // An unreadable dir proves nothing about what it holds.
      for (const e of await readdir(dir).catch(() => ((complete = false), []))) {
        if (await isRunnableCommandAsync(platform, api.join(dir, e))) {
          const s = stripExeSuffix(e, isWin, env)
          names.add(isWin ? s.toLowerCase() : s).add(isWin ? e.toLowerCase() : e)
        }
      }
    })
  )
  return complete ? names : null
}
