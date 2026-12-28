import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import {
  openCodeTuiPluginDirName,
  resolveOpenCodeTuiSource
} from '../../../shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'
import { PLUGIN_SOURCE_MAX_BYTES } from '../installation/plugin-source-limit'

function existingFile(home: string, path: string) {
  const stat = lstatSync(path)
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size > PLUGIN_SOURCE_MAX_BYTES ||
    realpathSync(path) !== join(realpathSync(home), relative(home, path))
  ) {
    return undefined
  }
  return readFileSync(path, 'utf8')
}

// Never create a directory or replace a file that changed after the guest inspected it.
function replaceExisting(home: string, path: string, previous: string, source: string): boolean {
  if (existingFile(home, path) !== previous) {
    return false
  }
  const tmp = `${path}.${randomUUID()}.tmp`
  let staged = false
  try {
    writeFileSync(tmp, source, { flag: 'wx', mode: lstatSync(path).mode & 0o777 })
    staged = true
    if (existingFile(home, path) !== previous) {
      return false
    }
    renameSync(tmp, path)
    staged = false
    return true
  } finally {
    if (staged) {
      rmSync(tmp, { force: true })
    }
  }
}

function digest(source: string): string {
  return createHash('sha256').update(source).digest('hex')
}

const OMP_DIGEST_PREFIX = '// @orca-omp-sha256 '

export function stampWslOmpSource(source: string): string {
  return `${OMP_DIGEST_PREFIX}${digest(source)}\n${source}`
}

export function readInstalledOmp(home: string, path: string, marker: string) {
  const installed = existingFile(home, path)
  if (
    !installed?.startsWith(marker) ||
    !installed.includes("const CONFIGURED_HOOK_PATH = '/hook/omp'") ||
    !installed.includes('ORCA_AGENT_HOOK_ENDPOINT')
  ) {
    return undefined
  }
  const body = installed.slice(marker.length)
  const stamped = body.startsWith(OMP_DIGEST_PREFIX)
  const source = stamped ? body.slice(body.indexOf('\n') + 1) : body
  // Older releases only marked ownership. Leave local additions around the generated module alone.
  if (stamped ? body !== stampWslOmpSource(source) : !source.trimEnd().endsWith('\n  })\n}')) {
    return undefined
  }
  return {
    hash: digest(source),
    refresh: (next?: string) =>
      !!next &&
      (stamped || !source.includes(next)) &&
      replaceExisting(home, path, installed, marker + stampWslOmpSource(next))
  }
}

/** Both entry points must belong to the same Orca release. A missing or edited copy stays untouched. */
export function readInstalledOpenCode(
  home: string,
  path: string,
  agent: 'opencode' | 'opencode2',
  refreshMirror: (tuiEntry: string | undefined, current: () => boolean) => Promise<boolean>
) {
  const source = existingFile(home, path)
  if (!source?.includes(`const ORCA_STATUS_AGENT = "${agent}";`)) {
    return undefined
  }
  const directory = openCodeTuiPluginDirName(basename(path))
  const tui = join(dirname(path), directory, 'tui.js')
  const { tuiSource: previous, isDerived } = resolveOpenCodeTuiSource(source, directory)
  if (existingFile(home, tui) !== previous) {
    return undefined
  }
  return {
    hash: digest(source),
    async refresh(next = source) {
      const current = () =>
        existingFile(home, path) === source && existingFile(home, tui) === previous
      if (!(await refreshMirror(isDerived ? tui : undefined, current))) {
        return false
      }
      if (source === next) {
        return true
      }
      const updated = resolveOpenCodeTuiSource(next, directory).tuiSource
      if (!replaceExisting(home, tui, previous, updated)) {
        return false
      }
      let published = false
      try {
        published = replaceExisting(home, path, source, next)
        return published
      } finally {
        if (!published) {
          replaceExisting(home, tui, updated, previous)
        }
      }
    }
  }
}
