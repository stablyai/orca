import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createTwoFilesPatch } from 'diff'
import { extractAstUnits } from './ast-unit-extractor.mjs'
import { loadNormalizedTargetFiles } from './bundle-normalizer.mjs'
import {
  alignChangedUnitBindings,
  matchModifiedUnits,
  subtractExactFiles,
  subtractExactUnits
} from './unit-matcher.mjs'

function countLines(text) {
  if (!text) {
    return 0
  }
  let count = 1
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      count += 1
    }
  }
  return count
}

function diffNonJsAssets(unmatchedBase, unmatchedHead) {
  const baseByPath = new Map()
  for (const file of unmatchedBase) {
    baseByPath.set(file.canonicalPath, file)
  }
  const headByPath = new Map()
  for (const file of unmatchedHead) {
    headByPath.set(file.canonicalPath, file)
  }

  const added = []
  const removed = []
  const changed = []

  for (const [path, baseFile] of baseByPath) {
    const headFile = headByPath.get(path)
    if (!headFile) {
      removed.push({
        path,
        bytes: baseFile.rawBytes,
        isText: baseFile.isText,
        patch: baseFile.isText
          ? createTwoFilesPatch(`base/${path}`, '/dev/null', baseFile.normalizedText, '', '', '', {
              context: 3
            })
          : null
      })
    } else {
      changed.push({
        path,
        baseBytes: baseFile.rawBytes,
        headBytes: headFile.rawBytes,
        deltaBytes: headFile.rawBytes - baseFile.rawBytes,
        isText: baseFile.isText && headFile.isText,
        patch:
          baseFile.isText && headFile.isText
            ? createTwoFilesPatch(
                `base/${path}`,
                `head/${path}`,
                baseFile.normalizedText,
                headFile.normalizedText,
                '',
                '',
                { context: 3 }
              )
            : null
      })
    }
  }

  for (const [path, headFile] of headByPath) {
    if (!baseByPath.has(path)) {
      added.push({
        path,
        bytes: headFile.rawBytes,
        isText: headFile.isText,
        patch: headFile.isText
          ? createTwoFilesPatch('/dev/null', `head/${path}`, '', headFile.normalizedText, '', '', {
              context: 3
            })
          : null
      })
    }
  }

  return { added, removed, changed }
}

/** Diff esbuild metafile input module bytes for orcad-server.js to give source-file attribution. */
function diffOrcadMetafile(baseTargetDir, headTargetDir) {
  const baseMetaPath = join(baseTargetDir, 'orcad-metafile.json')
  const headMetaPath = join(headTargetDir, 'orcad-metafile.json')
  if (!existsSync(baseMetaPath) || !existsSync(headMetaPath)) {
    return null
  }
  const readInputBytes = (metaPath) => {
    const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
    const serverOut = Object.values(meta.outputs ?? {}).find(
      (output) => output?.entryPoint === 'src/main/orcad/main.ts'
    )
    const inputs = serverOut?.inputs ?? {}
    const map = new Map()
    for (const [modPath, info] of Object.entries(inputs)) {
      const normalized = modPath.replaceAll('\\', '/').replace(/^(?:\.\.\/)+/, '')
      map.set(normalized, (map.get(normalized) ?? 0) + (info?.bytesInOutput ?? 0))
    }
    return map
  }

  const baseModules = readInputBytes(baseMetaPath)
  const headModules = readInputBytes(headMetaPath)
  const added = []
  const removed = []
  const changed = []

  for (const [mod, baseBytes] of baseModules) {
    if (!headModules.has(mod)) {
      removed.push({ module: mod, baseBytes, headBytes: 0, deltaBytes: -baseBytes })
    } else {
      const headBytes = headModules.get(mod)
      if (headBytes !== baseBytes) {
        changed.push({ module: mod, baseBytes, headBytes, deltaBytes: headBytes - baseBytes })
      }
    }
  }
  for (const [mod, headBytes] of headModules) {
    if (!baseModules.has(mod)) {
      added.push({ module: mod, baseBytes: 0, headBytes, deltaBytes: headBytes })
    }
  }

  const byImpact = (a, b) => Math.abs(b.deltaBytes) - Math.abs(a.deltaBytes)
  added.sort(byImpact)
  removed.sort(byImpact)
  changed.sort(byImpact)
  return { added, removed, changed }
}

function summarizePatchLines(patch) {
  let addedLines = 0
  let removedLines = 0
  for (const line of patch.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      addedLines += 1
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      removedLines += 1
    }
  }
  return { addedLines, removedLines }
}

export function diffTarget({ target, baseBuild, headBuild, log }) {
  const startedAt = performance.now()
  const baseFiles = loadNormalizedTargetFiles({
    target,
    targetDir: baseBuild.targetDirs[target],
    commitSha: baseBuild.commitSha,
    worktreeDir: baseBuild.worktreeDir,
    orcadServerSha256: baseBuild.orcadServerSha256
  })
  const headFiles = loadNormalizedTargetFiles({
    target,
    targetDir: headBuild.targetDirs[target],
    commitSha: headBuild.commitSha,
    worktreeDir: headBuild.worktreeDir,
    orcadServerSha256: headBuild.orcadServerSha256
  })

  const baseJsFiles = baseFiles.filter((f) => f.isJs)
  const headJsFiles = headFiles.filter((f) => f.isJs)
  const baseAssetFiles = baseFiles.filter((f) => !f.isJs)
  const headAssetFiles = headFiles.filter((f) => !f.isJs)

  const baseJsBytes = baseJsFiles.reduce((sum, f) => sum + f.rawBytes, 0)
  const headJsBytes = headJsFiles.reduce((sum, f) => sum + f.rawBytes, 0)
  const baseTotalBytes = baseFiles.reduce((sum, f) => sum + f.rawBytes, 0)
  const headTotalBytes = headFiles.reduce((sum, f) => sum + f.rawBytes, 0)

  const jsExact = subtractExactFiles(baseJsFiles, headJsFiles)
  const assetExact = subtractExactFiles(baseAssetFiles, headAssetFiles)
  const assetDiffs = diffNonJsAssets(assetExact.unmatchedBase, assetExact.unmatchedHead)

  let addedUnits = []
  let removedUnits = []
  let changedUnits = []
  let unchangedAstUnits = 0
  let movedUnchangedUnits = 0

  if (jsExact.unmatchedBase.length > 0 || jsExact.unmatchedHead.length > 0) {
    log(
      `[diff:${target}] ${jsExact.unmatchedBase.length} base / ${jsExact.unmatchedHead.length} head non-identical JS file(s) (${jsExact.unchangedCount} skipped as byte-identical); extracting AST units...`
    )
    const baseUnits = jsExact.unmatchedBase.flatMap((file) => extractAstUnits(file))
    const headUnits = jsExact.unmatchedHead.flatMap((file) => extractAstUnits(file))

    const unitExact = subtractExactUnits(baseUnits, headUnits)
    unchangedAstUnits = unitExact.unchangedUnits
    movedUnchangedUnits = unitExact.movedUnchangedUnits

    const matched = matchModifiedUnits(unitExact.unmatchedBase, unitExact.unmatchedHead)

    changedUnits = matched.changed
      .map(({ base, head, similarity }) => {
        const alignedHeadCode = alignChangedUnitBindings(base.canonicalCode, head.canonicalCode)
        if (alignedHeadCode === base.canonicalCode) {
          unchangedAstUnits += 1
          return null
        }
        const patch = createTwoFilesPatch(
          `base/${base.sourceFile ?? base.chunk}`,
          `head/${head.sourceFile ?? head.chunk}`,
          `${base.canonicalCode}\n`,
          `${alignedHeadCode}\n`,
          base.label,
          head.label,
          { context: 3 }
        )
        const { addedLines, removedLines } = summarizePatchLines(patch)
        return {
          kind: head.kind,
          chunk: head.chunk,
          baseChunk: base.chunk,
          sourceFile: head.sourceFile ?? base.sourceFile,
          label: head.label,
          baseLabel: base.label,
          anchors: [...new Set([...head.anchors, ...base.anchors])].slice(0, 12),
          baseBytes: base.rawBytes,
          headBytes: head.rawBytes,
          deltaBytes: head.rawBytes - base.rawBytes,
          addedLines,
          removedLines,
          similarity,
          patch
        }
      })
      .filter(Boolean)
      .sort(
        (a, b) =>
          Math.abs(b.deltaBytes) + b.addedLines * 20 - (Math.abs(a.deltaBytes) + a.addedLines * 20)
      )

    addedUnits = matched.added
      .map((u) => {
        const patch = createTwoFilesPatch(
          '/dev/null',
          `head/${u.sourceFile ?? u.chunk}`,
          '',
          `${u.canonicalCode}\n`,
          '',
          u.label,
          { context: 0 }
        )
        return {
          kind: u.kind,
          chunk: u.chunk,
          sourceFile: u.sourceFile,
          label: u.label,
          anchors: u.anchors.slice(0, 12),
          bytes: u.rawBytes,
          lines: countLines(u.canonicalCode),
          patch
        }
      })
      .sort((a, b) => b.bytes - a.bytes)

    removedUnits = matched.removed
      .map((u) => {
        const patch = createTwoFilesPatch(
          `base/${u.sourceFile ?? u.chunk}`,
          '/dev/null',
          `${u.canonicalCode}\n`,
          '',
          u.label,
          '',
          { context: 0 }
        )
        return {
          kind: u.kind,
          chunk: u.chunk,
          sourceFile: u.sourceFile,
          label: u.label,
          anchors: u.anchors.slice(0, 12),
          bytes: u.rawBytes,
          lines: countLines(u.canonicalCode),
          patch
        }
      })
      .sort((a, b) => b.bytes - a.bytes)
  } else {
    log(
      `[diff:${target}] All ${jsExact.unchangedCount} JS file(s) byte-identical after normalization.`
    )
  }

  const orcadMetafileDiff =
    target === 'orcad'
      ? diffOrcadMetafile(baseBuild.targetDirs.orcad, headBuild.targetDirs.orcad)
      : null

  const hasDiff =
    addedUnits.length > 0 ||
    removedUnits.length > 0 ||
    changedUnits.length > 0 ||
    assetDiffs.added.length > 0 ||
    assetDiffs.removed.length > 0 ||
    assetDiffs.changed.length > 0

  return {
    target,
    hasDiff,
    elapsedMs: Math.round(performance.now() - startedAt),
    stats: {
      baseTotalBytes,
      headTotalBytes,
      deltaTotalBytes: headTotalBytes - baseTotalBytes,
      baseJsBytes,
      headJsBytes,
      deltaJsBytes: headJsBytes - baseJsBytes,
      baseJsFiles: baseJsFiles.length,
      headJsFiles: headJsFiles.length,
      unchangedJsFiles: jsExact.unchangedCount,
      movedUnchangedFiles: jsExact.movedUnchangedFiles + assetExact.movedUnchangedFiles,
      unchangedAstUnits,
      movedUnchangedUnits,
      addedUnitsCount: addedUnits.length,
      addedUnitsBytes: addedUnits.reduce((sum, u) => sum + u.bytes, 0),
      removedUnitsCount: removedUnits.length,
      removedUnitsBytes: removedUnits.reduce((sum, u) => sum + u.bytes, 0),
      changedUnitsCount: changedUnits.length,
      changedUnitsDeltaBytes: changedUnits.reduce((sum, u) => sum + u.deltaBytes, 0),
      addedAssetsCount: assetDiffs.added.length,
      removedAssetsCount: assetDiffs.removed.length,
      changedAssetsCount: assetDiffs.changed.length
    },
    addedUnits,
    removedUnits,
    changedUnits,
    assetDiffs,
    orcadMetafileDiff
  }
}
