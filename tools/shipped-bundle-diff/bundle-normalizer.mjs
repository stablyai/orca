import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'

const JS_EXT_RE = /\.(?:js|mjs|cjs)$/
const TEXT_EXT_RE = /\.(?:js|mjs|cjs|css|html|json|svg)$/
const HASHED_ASSET_RE = /^(?:chunks|assets)\/(.+)-([A-Za-z0-9_-]{8})(\.[A-Za-z0-9]+)$/
const SOURCEMAP_COMMENT_RE =
  /(?:^|\n)[ \t]*\/\/[#@]\s*sourceMappingURL=[^\r\n]*|\/\*[#@]\s*sourceMappingURL=[\s\S]*?\*\//g
const PNPM_STORE_REL_PATH_RE = /(?:\.\.\/)+[^\s"'`\\]*?\/node_modules\//g

function sha256(data) {
  return createHash('sha256').update(data).digest('hex')
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function walkFiles(dir, base = dir, out = []) {
  if (!existsSync(dir)) {
    return out
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      walkFiles(fullPath, base, out)
    } else if (entry.isFile()) {
      out.push(relative(base, fullPath).replaceAll('\\', '/'))
    }
  }
  return out
}

function isSkippedMetadata(relPath) {
  if (relPath.endsWith('.map')) {
    return true
  }
  if (relPath.startsWith('.vite/')) {
    return true
  }
  if (relPath === '.orca-web-client-files.json' || relPath === 'orcad-metafile.json') {
    return true
  }
  return false
}

export function stripChunkHash(relPath) {
  const match = HASHED_ASSET_RE.exec(relPath)
  if (!match) {
    return relPath
  }
  const prefix = relPath.startsWith('chunks/') ? 'chunks/' : 'assets/'
  return `${prefix}${match[1]}${match[3]}`
}

/** Build a fast single-pass replacer for all emitted hashed basenames inside JS/HTML/CSS files. */
function buildHashedFilenameReplacer(relPaths) {
  const replacements = new Map()
  for (const relPath of relPaths) {
    const canonical = stripChunkHash(relPath)
    if (canonical === relPath) {
      continue
    }
    const rawBase = basename(relPath)
    const canonicalBase = basename(canonical)
    if (rawBase !== canonicalBase) {
      replacements.set(rawBase, canonicalBase)
    }
  }
  if (replacements.size === 0) {
    return (text) => text
  }
  // Sort longest first so a shorter suffix never shadows a longer basename.
  const keys = [...replacements.keys()].sort((a, b) => b.length - a.length)
  // Chunk regex alternations so V8 compiles them quickly even with ~1,800 assets.
  const regexes = []
  const batchSize = 250
  for (let i = 0; i < keys.length; i += batchSize) {
    const slice = keys.slice(i, i + batchSize).map(escapeRegExp)
    regexes.push(new RegExp(slice.join('|'), 'g'))
  }
  return (text) => {
    let result = text
    for (const regex of regexes) {
      result = result.replace(regex, (matched) => replacements.get(matched) ?? matched)
    }
    return result
  }
}

/**
 * Load and pre-normalize every shipped file in a target output directory.
 * Strips source-map comments, commit SHAs, worktree paths, and chunk hashes so
 * unchanged files produce an identical normalized SHA-256 and can be skipped cleanly.
 */
export function loadNormalizedTargetFiles({
  target,
  targetDir,
  commitSha,
  worktreeDir,
  orcadServerSha256
}) {
  const allRelPaths = walkFiles(targetDir)
    .filter((relPath) => !isSkippedMetadata(relPath))
    .sort()
  const replaceHashedFilenames = buildHashedFilenameReplacer(allRelPaths)
  const normalizedWorktreeDir = worktreeDir ? worktreeDir.replaceAll('\\', '/') : null
  const worktreeDirNoLeadingSlash = normalizedWorktreeDir?.replace(/^\/+/, '') ?? null

  const files = []
  for (const relPath of allRelPaths) {
    const absPath = join(targetDir, relPath)
    const rawBuffer = readFileSync(absPath)
    const isJs = JS_EXT_RE.test(relPath)
    const isText = TEXT_EXT_RE.test(relPath)
    const canonicalPath = stripChunkHash(relPath)
    const mapPath = isJs && existsSync(`${absPath}.map`) ? `${absPath}.map` : null

    if (!isText) {
      files.push({
        target,
        relPath,
        canonicalPath,
        absPath,
        mapPath: null,
        isJs: false,
        isText: false,
        rawBytes: rawBuffer.length,
        normalizedText: null,
        rawText: null,
        normalizedHash: sha256(rawBuffer)
      })
      continue
    }

    const rawText = rawBuffer.toString('utf8')
    let text = rawText.replaceAll('\r\n', '\n')
    text = text.replace(SOURCEMAP_COMMENT_RE, '')
    if (commitSha && commitSha.length === 40) {
      text = text.replaceAll(commitSha, '<BUILD_COMMIT>')
    }
    if (target === 'orcad' && relPath === 'orcad.js' && orcadServerSha256) {
      text = text.replaceAll(orcadServerSha256, '<ORCAD_SERVER_SHA256>')
    }
    if (normalizedWorktreeDir) {
      text = text.replaceAll(normalizedWorktreeDir, '<WORKTREE>')
    }
    if (worktreeDirNoLeadingSlash) {
      text = text.replaceAll(worktreeDirNoLeadingSlash, '<WORKTREE>')
    }
    text = text.replace(PNPM_STORE_REL_PATH_RE, 'node_modules/')
    text = replaceHashedFilenames(text)

    files.push({
      target,
      relPath,
      canonicalPath,
      absPath,
      mapPath,
      isJs,
      isText: true,
      rawBytes: rawBuffer.length,
      rawText,
      normalizedText: text,
      normalizedHash: sha256(text)
    })
  }

  return files
}
