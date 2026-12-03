import { readFileSync } from 'node:fs'

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64_DECODE = new Int8Array(128).fill(-1)
for (let i = 0; i < BASE64_CHARS.length; i += 1) {
  BASE64_DECODE[BASE64_CHARS.charCodeAt(i)] = i
}

/** Normalize a sourcemap source path into a stable repo-relative POSIX path. */
export function normalizeSourcePath(rawSource) {
  if (typeof rawSource !== 'string' || rawSource.length === 0) {
    return null
  }
  const posixPath = rawSource.replaceAll('\\', '/')
  const nodeModulesIndex = posixPath.lastIndexOf('/node_modules/')
  if (nodeModulesIndex !== -1) {
    return posixPath.slice(nodeModulesIndex + 1)
  }
  const stripped = posixPath.replace(/^(?:\.\.\/)+/, '').replace(/^\.\//, '')
  return stripped || null
}

/** Decode V3 sourcemap VLQ mappings into per-line sorted arrays of [generatedCol, sourceIndex]. */
export function decodeSourcemapLines(mapJson) {
  const sources = Array.isArray(mapJson.sources) ? mapJson.sources.map(normalizeSourcePath) : []
  const mappings = typeof mapJson.mappings === 'string' ? mapJson.mappings : ''
  const lines = []
  let currentLine = []
  let genCol = 0
  let sourceIndex = 0
  let origLine = 0
  let origCol = 0
  let nameIndex = 0
  let i = 0
  const len = mappings.length

  const readVlq = () => {
    let result = 0
    let shift = 0
    let continuation = true
    while (continuation && i < len) {
      const code = mappings.charCodeAt(i)
      i += 1
      const digit = code < 128 ? BASE64_DECODE[code] : -1
      if (digit === -1) {
        return 0
      }
      continuation = (digit & 32) !== 0
      result += (digit & 31) << shift
      shift += 5
    }
    return (result & 1) === 1 ? -(result >> 1) : result >> 1
  }

  while (i < len) {
    const ch = mappings.charCodeAt(i)
    if (ch === 59) {
      // ';' advances generated line
      lines.push(currentLine)
      currentLine = []
      genCol = 0
      i += 1
      continue
    }
    if (ch === 44) {
      // ',' separates segments
      i += 1
      continue
    }
    genCol += readVlq()
    if (i < len && mappings.charCodeAt(i) !== 44 && mappings.charCodeAt(i) !== 59) {
      sourceIndex += readVlq()
      origLine += readVlq()
      origCol += readVlq()
      if (i < len && mappings.charCodeAt(i) !== 44 && mappings.charCodeAt(i) !== 59) {
        nameIndex += readVlq()
      }
      currentLine.push(genCol, sourceIndex)
    }
  }
  lines.push(currentLine)
  // Keep origLine/origCol/nameIndex referenced for VLQ accumulator state.
  void origLine
  void origCol
  void nameIndex
  return { sources, lines }
}

function buildLineStarts(text) {
  const starts = [0]
  let idx = text.indexOf('\n')
  while (idx !== -1) {
    starts.push(idx + 1)
    idx = text.indexOf('\n', idx + 1)
  }
  return starts
}

function offsetToLineCol(lineStarts, offset) {
  let lo = 0
  let hi = lineStarts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (lineStarts[mid] <= offset) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  return { line: lo, col: offset - lineStarts[lo] }
}

/** Build an offset -> repo-relative source file resolver from a hidden .js.map file. */
export function createSourcemapResolver(mapPath, rawCode) {
  let mapJson
  try {
    mapJson = JSON.parse(readFileSync(mapPath, 'utf8'))
  } catch {
    return null
  }
  const { sources, lines } = decodeSourcemapLines(mapJson)
  if (sources.length === 0 || lines.length === 0) {
    return null
  }
  const lineStarts = buildLineStarts(rawCode)

  const lookupAt = (offset) => {
    const { line, col } = offsetToLineCol(lineStarts, offset)
    const segments = lines[line]
    if (!segments || segments.length === 0) {
      return null
    }
    let lo = 0
    let hi = segments.length / 2 - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (segments[mid * 2] <= col) {
        lo = mid
      } else {
        hi = mid - 1
      }
    }
    const segCol = segments[lo * 2]
    if (segCol > col) {
      return null
    }
    return sources[segments[lo * 2 + 1]] ?? null
  }

  return {
    /** Return the first non-null source file mapped inside [start, end]. */
    resolveSpan(start, end) {
      const direct = lookupAt(start)
      if (direct) {
        return direct
      }
      const span = end - start
      if (span <= 0) {
        return null
      }
      const step = Math.max(16, Math.floor(span / 8))
      for (let pos = start + step; pos < end; pos += step) {
        const hit = lookupAt(pos)
        if (hit) {
          return hit
        }
      }
      return null
    }
  }
}

/** Build an offset -> source file resolver from Rolldown's unminified `// path` region comments (e.g. preload). */
export function createCommentRegionResolver(rawCode) {
  const markers = []
  const pattern = /^\/\/ ([^\n]+)$/gm
  let match = pattern.exec(rawCode)
  while (match !== null) {
    const raw = match[1].trim()
    if (
      raw.startsWith('src/') ||
      raw.startsWith('node_modules/') ||
      raw.includes('/node_modules/') ||
      raw.startsWith('../')
    ) {
      const normalized = normalizeSourcePath(raw)
      if (normalized) {
        markers.push({ offset: match.index, source: normalized })
      }
    }
    match = pattern.exec(rawCode)
  }
  if (markers.length === 0) {
    return null
  }
  return {
    resolveSpan(start) {
      let lo = 0
      let hi = markers.length - 1
      if (start < markers[0].offset) {
        return null
      }
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (markers[mid].offset <= start) {
          lo = mid
        } else {
          hi = mid - 1
        }
      }
      return markers[lo].source
    }
  }
}
