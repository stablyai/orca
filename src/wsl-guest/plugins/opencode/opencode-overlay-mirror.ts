import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync,
  symlinkSync,
  unlinkSync
} from 'node:fs'
import { join } from 'node:path'
import { mirrorEntry } from '../../../main/pty/scrollback/overlay-mirror'

/** A surviving WSL overlay may point at a different config after a shell profile edit. */
export function checkOpenCodeMirror(
  sourceDir: string,
  overlayDir: string,
  excludedPluginEntries: ReadonlySet<string>,
  updateLinks: boolean
): boolean {
  const updates: (() => void)[] = []
  const inspect = (source: string, mirror: string, excluded: ReadonlySet<string>) => {
    if (!lstatSync(mirror).isDirectory()) {
      return false
    }
    const added = new Set(statSync(source, { throwIfNoEntry: false }) ? readdirSync(source) : [])
    for (const entry of readdirSync(mirror, { withFileTypes: true })) {
      const name = entry.name
      if (excluded.has(name)) {
        continue
      }
      if (!entry.isSymbolicLink()) {
        if (added.has(name)) {
          return false
        }
        continue
      }
      const link = join(mirror, name)
      const target = join(source, name)
      if (readlinkSync(link) !== target) {
        return false
      }
      if (!added.delete(name)) {
        updates.push(() => {
          if (readlinkSync(link) === target && !lstatSync(target, { throwIfNoEntry: false })) {
            unlinkSync(link)
          }
        })
      }
    }
    for (const name of added) {
      if (!excluded.has(name)) {
        updates.push(() => symlinkSync(join(source, name), join(mirror, name)))
      }
    }
    return true
  }
  const plugins = join(sourceDir, 'plugins')
  if (
    !inspect(sourceDir, overlayDir, new Set(['plugins'])) ||
    !inspect(
      lstatSync(plugins, { throwIfNoEntry: false })?.isSymbolicLink()
        ? realpathSync(plugins)
        : plugins,
      join(overlayDir, 'plugins'),
      excludedPluginEntries
    ) ||
    (!updateLinks && updates.length)
  ) {
    return false
  }
  for (const update of updates) {
    update()
  }
  return true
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
