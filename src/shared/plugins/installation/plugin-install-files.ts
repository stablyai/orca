import { normalizePluginManifestEntryPath } from './plugin-path-safety'
import { PLUGIN_MANIFEST_FILENAME, type PluginManifest } from '../manifest/plugin-manifest'

/** Select from a source tree only. An installed tree is always verified in full. */
export function pluginInstallFiles(manifest: PluginManifest) {
  if (manifest.manifestVersion !== 2 || !manifest.files) {
    return undefined
  }
  const roots = new Set(manifest.files.map(normalizePluginManifestEntryPath))
  const parents = new Set<string>()
  for (const path of roots) {
    for (let end = path.indexOf('/'); end !== -1; end = path.indexOf('/', end + 1)) {
      parents.add(path.slice(0, end))
    }
  }

  const includes = (path: string): boolean => {
    if (
      path.toLowerCase() === PLUGIN_MANIFEST_FILENAME ||
      /^(?:readme|license)(?:[._-][^/]*)?$/i.test(path)
    ) {
      return true
    }
    for (let end = path.length; end > 0; end = path.lastIndexOf('/', end - 1)) {
      if (roots.has(path.slice(0, end))) {
        return true
      }
    }
    return false
  }
  return { includes, parents, roots }
}
