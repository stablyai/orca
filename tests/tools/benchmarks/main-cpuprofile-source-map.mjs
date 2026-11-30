// Maps V8 profile frames in the bundled main process back to source files through the bundle's source maps.
// Nearest-preceding mappings: esbuild's source-less segments made exact lookup classify ~1/3 of busy samples as unknown.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { TraceMap, decodedMappings } from '@jridgewell/trace-mapping'

const indexCache = new Map()

/** Per generated line: columns that carry a source, ascending, for a lower-bound scan. */
function mappingIndexFor(url) {
  if (indexCache.has(url)) {
    return indexCache.get(url)
  }
  let built = null
  // Heap profiles carry bare paths where CPU profiles carry file:// URLs.
  if (url.startsWith('file://') || url.startsWith('/') || /^[A-Za-z]:[\\/]/.test(url)) {
    const filePath = url.startsWith('file://') ? fileURLToPath(url) : url
    try {
      const map = new TraceMap(JSON.parse(readFileSync(`${filePath}.map`, 'utf8')))
      const lines = decodedMappings(map)
      built = {
        dir: dirname(filePath),
        sources: map.sources,
        names: map.names,
        lines: lines.map((segments) => segments.filter((segment) => segment.length >= 4))
      }
    } catch {
      built = null
    }
  }
  indexCache.set(url, built)
  return built
}

function sourceRelative(dir, source) {
  const absolute = resolve(dir, source).replaceAll('\\', '/')
  const nodeModules = absolute.lastIndexOf('/node_modules/')
  if (nodeModules !== -1) {
    return absolute.slice(nodeModules + 1)
  }
  const marker = absolute.indexOf('/src/')
  return marker === -1 ? absolute : absolute.slice(marker + 1)
}

/** { file, name } for a bundled frame (file is "src/..." or "node_modules/..."), or null when it has no mapping. */
export function frameSource(frame) {
  if (!frame.url) {
    return null
  }
  const index = mappingIndexFor(frame.url)
  if (!index) {
    return null
  }
  const segments = index.lines[frame.lineNumber] ?? []
  let chosen = null
  for (const segment of segments) {
    if (segment[0] > frame.columnNumber) {
      break
    }
    chosen = segment
  }
  if (!chosen) {
    return null
  }
  return {
    file: sourceRelative(index.dir, index.sources[chosen[1]] ?? '?'),
    name: (chosen.length >= 5 ? index.names[chosen[4]] : null) ?? frame.functionName ?? '(anon)'
  }
}

/** Source-relative origin of a frame, e.g. "src/main/git/status/porcelain.ts:parseEntry". */
export function originOf(frame) {
  if (!frame.url) {
    return frame.functionName ? `<internal:${frame.functionName}>` : '<unknown>'
  }
  if (!mappingIndexFor(frame.url)) {
    return frame.url
  }
  const source = frameSource(frame)
  return source
    ? `${source.file}:${source.name}`
    : `${frame.url}#unmapped:${frame.lineNumber}:${frame.columnNumber}`
}
