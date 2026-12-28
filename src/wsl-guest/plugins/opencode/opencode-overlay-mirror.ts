import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync
} from 'node:fs'
import { join } from 'node:path'
import { mirrorEntry } from '../../../main/pty/scrollback/overlay-mirror'

/** A surviving WSL overlay may point at a different config after a shell profile edit. */
export function matchesOpenCodeMirror(
  sourceDir: string,
  overlayDir: string,
  excludedPluginEntries: ReadonlySet<string>
): boolean {
  const matches = (source: string, mirror: string, excluded: ReadonlySet<string>) => {
    if (!lstatSync(mirror).isDirectory()) {
      return false
    }
    const names = new Set(existsSync(source) ? readdirSync(source) : [])
    for (const name of names) {
      if (!excluded.has(name) && readlinkSync(join(mirror, name)) !== join(source, name)) {
        return false
      }
    }
    return readdirSync(mirror, { withFileTypes: true }).every(
      (entry) => !entry.isSymbolicLink() || names.has(entry.name)
    )
  }
  const plugins = join(sourceDir, 'plugins')
  return (
    matches(sourceDir, overlayDir, new Set(['plugins'])) &&
    matches(
      existsSync(plugins) ? realpathSync(plugins) : plugins,
      join(overlayDir, 'plugins'),
      excludedPluginEntries
    )
  )
}

export function mirrorOpenCodeConfig(
  sourceDir: string,
  overlayDir: string,
  excludedPluginEntries: ReadonlySet<string>
): void {
  for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
    const sourcePath = join(sourceDir, entry.name)
    if (entry.name === 'plugins') {
      const isSymlink = entry.isSymbolicLink()
      let isLinkPointingToDir = false
      if (isSymlink) {
        try {
          isLinkPointingToDir = statSync(sourcePath).isDirectory()
        } catch {
          isLinkPointingToDir = false
        }
      }
      if ((!isSymlink && entry.isDirectory()) || isLinkPointingToDir) {
        const resolvedSource = isLinkPointingToDir ? realpathSync(sourcePath) : sourcePath
        const overlayPluginsDir = join(overlayDir, 'plugins')
        mkdirSync(overlayPluginsDir, { recursive: true })
        for (const pluginEntry of readdirSync(resolvedSource, { withFileTypes: true })) {
          if (excludedPluginEntries.has(pluginEntry.name)) {
            continue
          }
          mirrorEntry(
            join(resolvedSource, pluginEntry.name),
            join(overlayPluginsDir, pluginEntry.name)
          )
        }
        continue
      }
    }
    mirrorEntry(sourcePath, join(overlayDir, entry.name))
  }
}
