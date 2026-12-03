function formatBytes(bytes) {
  const abs = Math.abs(bytes)
  const sign = bytes < 0 ? '-' : ''
  if (abs < 1024) {
    return `${sign}${abs} B`
  }
  if (abs < 1024 * 1024) {
    return `${sign}${(abs / 1024).toFixed(1)} KiB`
  }
  return `${sign}${(abs / (1024 * 1024)).toFixed(2)} MiB`
}

function formatSignedBytes(bytes) {
  if (bytes === 0) {
    return '0 B'
  }
  return bytes > 0 ? `+${formatBytes(bytes)}` : formatBytes(bytes)
}

/** Group JS unit changes by source file (when attributed) or chunk for compact reviewer summaries. */
function groupChangesByLocation(targetResult) {
  const groups = new Map()
  const ensure = (location) => {
    let g = groups.get(location)
    if (!g) {
      g = {
        location,
        added: 0,
        removed: 0,
        changed: 0,
        addedBytes: 0,
        removedBytes: 0,
        changedDeltaBytes: 0,
        impactBytes: 0,
        anchors: new Set()
      }
      groups.set(location, g)
    }
    return g
  }

  for (const u of targetResult.addedUnits) {
    const g = ensure(u.sourceFile ?? u.chunk)
    g.added += 1
    g.addedBytes += u.bytes
    g.impactBytes += u.bytes
    for (const a of u.anchors) {
      if (g.anchors.size < 8) {
        g.anchors.add(a)
      }
    }
  }
  for (const u of targetResult.removedUnits) {
    const g = ensure(u.sourceFile ?? u.chunk)
    g.removed += 1
    g.removedBytes += u.bytes
    g.impactBytes += u.bytes
    for (const a of u.anchors) {
      if (g.anchors.size < 8) {
        g.anchors.add(a)
      }
    }
  }
  for (const u of targetResult.changedUnits) {
    const g = ensure(u.sourceFile ?? u.chunk)
    g.changed += 1
    g.changedDeltaBytes += u.deltaBytes
    g.impactBytes += Math.abs(u.deltaBytes) + (u.addedLines + u.removedLines) * 20
    for (const a of u.anchors) {
      if (g.anchors.size < 8) {
        g.anchors.add(a)
      }
    }
  }

  return [...groups.values()].sort((a, b) => b.impactBytes - a.impactBytes)
}

export function formatMarkdownSummary({
  baseBuild,
  headBuild,
  results,
  diffFilePath,
  totalElapsedMs
}) {
  const anyDiff = results.some((r) => r.hasDiff)
  const lines = []
  lines.push('# Shipped Bundle Diff Report')
  lines.push('')
  lines.push(
    `- **Base:** \`${baseBuild.ref}\` (\`${baseBuild.commitSha ? baseBuild.commitSha.slice(0, 11) : 'prebuilt'}\`)`
  )
  lines.push(
    `- **Head:** \`${headBuild.ref}\` (\`${headBuild.commitSha ? headBuild.commitSha.slice(0, 11) : 'prebuilt'}\`)`
  )
  lines.push(
    `- **Switch defines:** \`ORCA_LAYOUT_OWNER="window"\`, \`ORCA_SIDEBAR_INPUTS="window"\` (release switch-off)`
  )
  lines.push(
    `- **Status:** ${anyDiff ? '**DIFF DETECTED**' : '**ZERO DIFF** (shipped code identical)'}`
  )
  lines.push(`- **Elapsed:** ${(totalElapsedMs / 1000).toFixed(1)}s`)
  if (diffFilePath) {
    lines.push(`- **Full diff:** \`${diffFilePath}\``)
  }
  lines.push('')
  lines.push('## Target Summary')
  lines.push('')
  lines.push(
    '| Target | Status | JS Bytes (Base -> Head) | Delta | Added Units | Removed Units | Changed Units | Asset Diffs | Moved (0-diff) |'
  )
  lines.push('|---|---|---:|---:|---:|---:|---:|---:|---:|')
  for (const r of results) {
    const s = r.stats
    const assetCount = s.addedAssetsCount + s.removedAssetsCount + s.changedAssetsCount
    lines.push(
      `| \`${r.target}\` | ${r.hasDiff ? 'CHANGED' : 'IDENTICAL'} | ${formatBytes(s.baseJsBytes)} -> ${formatBytes(s.headJsBytes)} | ${formatSignedBytes(s.deltaJsBytes)} | ${s.addedUnitsCount} (${formatSignedBytes(s.addedUnitsBytes)}) | ${s.removedUnitsCount} (${formatSignedBytes(-s.removedUnitsBytes)}) | ${s.changedUnitsCount} (${formatSignedBytes(s.changedUnitsDeltaBytes)}) | ${assetCount} | ${s.movedUnchangedFiles}f / ${s.movedUnchangedUnits}u |`
    )
  }
  lines.push('')

  for (const r of results) {
    if (!r.hasDiff) {
      continue
    }
    lines.push(`## Target: \`${r.target}\``)
    lines.push('')
    const groups = groupChangesByLocation(r)
    if (groups.length > 0) {
      lines.push(`### Changed Modules / Chunks (${groups.length} total, top 25 by impact)`)
      lines.push('')
      lines.push(
        '| Module / Chunk | +Added | -Removed | ~Changed | Net Size | Key Symbols / Anchors |'
      )
      lines.push('|---|---:|---:|---:|---:|---|')
      for (const g of groups.slice(0, 25)) {
        const netBytes = g.addedBytes - g.removedBytes + g.changedDeltaBytes
        const anchors = [...g.anchors].slice(0, 5).join(', ')
        lines.push(
          `| \`${g.location}\` | ${g.added} (${formatSignedBytes(g.addedBytes)}) | ${g.removed} (${formatSignedBytes(-g.removedBytes)}) | ${g.changed} (${formatSignedBytes(g.changedDeltaBytes)}) | ${formatSignedBytes(netBytes)} | ${anchors || '-'} |`
        )
      }
      if (groups.length > 25) {
        lines.push('')
        lines.push(`_...and ${groups.length - 25} more module(s)/chunk(s); see full diff file._`)
      }
      lines.push('')
    }

    if (r.addedUnits.length > 0) {
      lines.push(`### Top Added Units (${r.addedUnits.length} total)`)
      lines.push('')
      for (const u of r.addedUnits.slice(0, 15)) {
        lines.push(`- \`+${formatBytes(u.bytes)}\` (${u.lines} lines) \`${u.label}\``)
      }
      lines.push('')
    }

    if (r.removedUnits.length > 0) {
      lines.push(`### Top Removed Units (${r.removedUnits.length} total)`)
      lines.push('')
      for (const u of r.removedUnits.slice(0, 15)) {
        lines.push(`- \`-${formatBytes(u.bytes)}\` (${u.lines} lines) \`${u.label}\``)
      }
      lines.push('')
    }

    if (r.changedUnits.length > 0) {
      lines.push(`### Top Changed Units (${r.changedUnits.length} total)`)
      lines.push('')
      for (const u of r.changedUnits.slice(0, 20)) {
        lines.push(
          `- \`${formatSignedBytes(u.deltaBytes)}\` (+${u.addedLines}/-${u.removedLines} lines) \`${u.label}\``
        )
      }
      lines.push('')
    }

    const totalAssets =
      r.assetDiffs.added.length + r.assetDiffs.removed.length + r.assetDiffs.changed.length
    if (totalAssets > 0) {
      lines.push(`### Non-JS Asset Changes (${totalAssets} total)`)
      lines.push('')
      for (const a of r.assetDiffs.added.slice(0, 15)) {
        lines.push(`- ADDED \`${a.path}\` (+${formatBytes(a.bytes)})`)
      }
      for (const a of r.assetDiffs.removed.slice(0, 15)) {
        lines.push(`- REMOVED \`${a.path}\` (-${formatBytes(a.bytes)})`)
      }
      for (const a of r.assetDiffs.changed.slice(0, 15)) {
        lines.push(`- CHANGED \`${a.path}\` (${formatSignedBytes(a.deltaBytes)})`)
      }
      lines.push('')
    }

    if (r.orcadMetafileDiff) {
      const { added, removed, changed } = r.orcadMetafileDiff
      if (added.length > 0 || removed.length > 0 || changed.length > 0) {
        lines.push(
          `### orcad-server.js Source Module Delta (esbuild metafile: +${added.length} / -${removed.length} / ~${changed.length})`
        )
        lines.push('')
        const combined = [...added, ...removed, ...changed]
          .sort((a, b) => Math.abs(b.deltaBytes) - Math.abs(a.deltaBytes))
          .slice(0, 25)
        lines.push('| Source Module | Base | Head | Delta |')
        lines.push('|---|---:|---:|---:|')
        for (const m of combined) {
          lines.push(
            `| \`${m.module}\` | ${formatBytes(m.baseBytes)} | ${formatBytes(m.headBytes)} | ${formatSignedBytes(m.deltaBytes)} |`
          )
        }
        lines.push('')
      }
    }
  }

  return `${lines.join('\n')}\n`
}

export function formatFullDiffDocument({ baseBuild, headBuild, results }) {
  const sections = []
  sections.push(
    `# Shipped Bundle Unified Diff\n# Base: ${baseBuild.ref} (${baseBuild.commitSha ?? 'prebuilt'})\n# Head: ${headBuild.ref} (${headBuild.commitSha ?? 'prebuilt'})\n`
  )

  for (const r of results) {
    if (!r.hasDiff) {
      sections.push(`\n========== TARGET: ${r.target} (IDENTICAL — 0 diffs) ==========\n`)
      continue
    }
    sections.push(
      `\n========== TARGET: ${r.target} (+${r.addedUnits.length} added, -${r.removedUnits.length} removed, ~${r.changedUnits.length} changed units; JS delta ${formatSignedBytes(r.stats.deltaJsBytes)}) ==========\n`
    )

    for (const u of r.changedUnits) {
      sections.push(
        `\n### [CHANGED] ${u.label} (${formatSignedBytes(u.deltaBytes)}, +${u.addedLines}/-${u.removedLines} lines, sim=${u.similarity})\n${u.patch}`
      )
    }
    for (const u of r.addedUnits) {
      sections.push(
        `\n### [ADDED] ${u.label} (+${formatBytes(u.bytes)}, ${u.lines} lines)\n${u.patch}`
      )
    }
    for (const u of r.removedUnits) {
      sections.push(
        `\n### [REMOVED] ${u.label} (-${formatBytes(u.bytes)}, ${u.lines} lines)\n${u.patch}`
      )
    }
    for (const a of r.assetDiffs.changed) {
      sections.push(
        `\n### [ASSET CHANGED] ${a.path} (${formatSignedBytes(a.deltaBytes)})\n${a.patch ?? '(binary asset changed)\n'}`
      )
    }
    for (const a of r.assetDiffs.added) {
      sections.push(
        `\n### [ASSET ADDED] ${a.path} (+${formatBytes(a.bytes)})\n${a.patch ?? '(binary asset added)\n'}`
      )
    }
    for (const a of r.assetDiffs.removed) {
      sections.push(
        `\n### [ASSET REMOVED] ${a.path} (-${formatBytes(a.bytes)})\n${a.patch ?? '(binary asset removed)\n'}`
      )
    }
  }

  return sections.join('\n')
}

export function buildJsonReport({ baseBuild, headBuild, results, diffFilePath, totalElapsedMs }) {
  return {
    base: { ref: baseBuild.ref, commitSha: baseBuild.commitSha, timings: baseBuild.timings },
    head: { ref: headBuild.ref, commitSha: headBuild.commitSha, timings: headBuild.timings },
    hasDiff: results.some((r) => r.hasDiff),
    totalElapsedMs,
    diffFilePath: diffFilePath ?? null,
    targets: results.map((r) => ({
      target: r.target,
      hasDiff: r.hasDiff,
      elapsedMs: r.elapsedMs,
      stats: r.stats,
      addedUnits: r.addedUnits.map(({ patch: _patch, ...rest }) => rest),
      removedUnits: r.removedUnits.map(({ patch: _patch, ...rest }) => rest),
      changedUnits: r.changedUnits.map(({ patch: _patch, ...rest }) => rest),
      assetDiffs: {
        added: r.assetDiffs.added.map(({ patch: _patch, ...rest }) => rest),
        removed: r.assetDiffs.removed.map(({ patch: _patch, ...rest }) => rest),
        changed: r.assetDiffs.changed.map(({ patch: _patch, ...rest }) => rest)
      },
      orcadMetafileDiff: r.orcadMetafileDiff
    }))
  }
}
