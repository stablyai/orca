const CANONICAL_BINDING_RE = /(?<![A-Za-z0-9_$])(?:_v\d+|\$g\d+|\$e\d+)(?![A-Za-z0-9_$])/g

function bindingNamespace(token) {
  if (token.startsWith('_v')) {
    return '_v'
  }
  if (token.startsWith('$g')) {
    return '$g'
  }
  return '$e'
}

/**
 * Bijectively align canonical binding numbers (_v*, $g*, $e*) in `headCode` to `baseCode`
 * using each binding's masked usage-line contexts. Pure α-conversion (1-to-1 bijection), so
 * semantic changes are never hidden while variable-index shifts in large functions collapse.
 */
export function alignChangedUnitBindings(baseCode, headCode) {
  const collectContexts = (code) => {
    const byNs = { _v: new Map(), $g: new Map(), $e: new Map() }
    for (const rawLine of code.split('\n')) {
      const trimmed = rawLine.trim()
      if (!trimmed) {
        continue
      }
      const matches = trimmed.match(CANONICAL_BINDING_RE)
      if (!matches) {
        continue
      }
      const unique = new Set(matches)
      for (const tok of unique) {
        const ns = bindingNamespace(tok)
        const masked = trimmed.replace(CANONICAL_BINDING_RE, (m) => (m === tok ? '@@' : '_'))
        let map = byNs[ns].get(tok)
        if (!map) {
          map = new Map()
          byNs[ns].set(tok, map)
        }
        map.set(masked, (map.get(masked) ?? 0) + 1)
      }
    }
    return byNs
  }

  const baseCtx = collectContexts(baseCode)
  const headCtx = collectContexts(headCode)
  const renameMap = new Map()

  const multisetDice = (mapA, mapB) => {
    let totalA = 0
    let totalB = 0
    let overlap = 0
    for (const c of mapA.values()) {
      totalA += c
    }
    for (const c of mapB.values()) {
      totalB += c
    }
    if (totalA === 0 || totalB === 0) {
      return 0
    }
    const [smaller, larger] = mapA.size <= mapB.size ? [mapA, mapB] : [mapB, mapA]
    for (const [key, count] of smaller) {
      const other = larger.get(key)
      if (other) {
        overlap += Math.min(count, other)
      }
    }
    return (2 * overlap) / (totalA + totalB)
  }

  for (const ns of ['_v', '$g', '$e']) {
    const bMap = baseCtx[ns]
    const hMap = headCtx[ns]
    if (bMap.size === 0 || hMap.size === 0) {
      continue
    }

    const lineIndex = new Map()
    for (const [bTok, ctxMap] of bMap) {
      for (const template of ctxMap.keys()) {
        let bucket = lineIndex.get(template)
        if (!bucket) {
          bucket = []
          lineIndex.set(template, bucket)
        }
        if (bucket.length < 32) {
          bucket.push(bTok)
        }
      }
    }

    const pairs = []
    for (const [hTok, hCtxMap] of hMap) {
      const candidates = new Set()
      for (const template of hCtxMap.keys()) {
        const bucket = lineIndex.get(template)
        if (bucket) {
          for (const bTok of bucket) {
            candidates.add(bTok)
          }
        }
      }
      for (const bTok of candidates) {
        const score = multisetDice(bMap.get(bTok), hCtxMap)
        if (score >= 0.25) {
          pairs.push({ bTok, hTok, score, sameName: bTok === hTok ? 1 : 0 })
        }
      }
    }

    pairs.sort((a, b) => b.score - a.score || b.sameName - a.sameName)
    const usedBase = new Set()
    const usedHead = new Set()
    for (const pair of pairs) {
      if (usedBase.has(pair.bTok) || usedHead.has(pair.hTok)) {
        continue
      }
      usedBase.add(pair.bTok)
      usedHead.add(pair.hTok)
      renameMap.set(pair.hTok, pair.bTok)
    }

    let newIndex = 0
    for (const hTok of hMap.keys()) {
      if (usedHead.has(hTok)) {
        continue
      }
      if (!bMap.has(hTok) && !usedBase.has(hTok)) {
        renameMap.set(hTok, hTok)
        usedBase.add(hTok)
      } else {
        let candidate = `${ns}New${newIndex}`
        while (bMap.has(candidate) || usedBase.has(candidate)) {
          newIndex += 1
          candidate = `${ns}New${newIndex}`
        }
        newIndex += 1
        renameMap.set(hTok, candidate)
        usedBase.add(candidate)
      }
    }
  }

  if (renameMap.size === 0) {
    return headCode
  }
  return headCode.replace(CANONICAL_BINDING_RE, (tok) => renameMap.get(tok) ?? tok)
}

function buildFeatureTokens(unit) {
  const lineSet = new Set()
  const rawLines = unit.canonicalCode.split('\n')
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim()
    if (trimmed.length >= 6 && trimmed !== '{' && trimmed !== '}' && trimmed !== '});') {
      if (trimmed.length > 240) {
        for (const chunk of trimmed.split(/,\s*/)) {
          const item = chunk.trim()
          if (item.length >= 4) {
            lineSet.add(item)
          }
        }
      } else {
        lineSet.add(trimmed)
      }
    }
  }
  const anchorSet = new Set(unit.anchors)
  return { lineSet, anchorSet }
}

function diceSimilarity(setA, setB) {
  if (setA.size === 0 && setB.size === 0) {
    return 0
  }
  const [smaller, larger] = setA.size <= setB.size ? [setA, setB] : [setB, setA]
  let overlap = 0
  for (const item of smaller) {
    if (larger.has(item)) {
      overlap += 1
    }
  }
  return (2 * overlap) / (setA.size + setB.size)
}

function areKindsCompatible(kindA, kindB) {
  if (kindA === kindB) {
    return true
  }
  const declKinds = new Set(['function', 'class', 'var'])
  return declKinds.has(kindA) && declKinds.has(kindB)
}

/**
 * Pair unmatched base and head AST units using exact (sourceFile, declaredName) first,
 * then inverted-index weighted similarity over canonical lines and distinctive anchors.
 */
export function matchModifiedUnits(unmatchedBase, unmatchedHead) {
  if (unmatchedBase.length === 0 || unmatchedHead.length === 0) {
    return {
      changed: [],
      removed: unmatchedBase,
      added: unmatchedHead
    }
  }

  const usedBase = new Set()
  const usedHead = new Set()
  const changed = []

  const baseBySourceAndName = new Map()
  for (let i = 0; i < unmatchedBase.length; i += 1) {
    const u = unmatchedBase[i]
    if (!u.sourceFile || !u.declaredName || u.declaredName.length < 4) {
      continue
    }
    const key = `${u.sourceFile}::${u.kind}::${u.declaredName}`
    const list = baseBySourceAndName.get(key)
    if (list) {
      list.push(i)
    } else {
      baseBySourceAndName.set(key, [i])
    }
  }
  for (let j = 0; j < unmatchedHead.length; j += 1) {
    const h = unmatchedHead[j]
    if (!h.sourceFile || !h.declaredName || h.declaredName.length < 4) {
      continue
    }
    const key = `${h.sourceFile}::${h.kind}::${h.declaredName}`
    const list = baseBySourceAndName.get(key)
    if (!list || list.length === 0) {
      continue
    }
    const baseIdx = list.shift()
    usedBase.add(baseIdx)
    usedHead.add(j)
    changed.push({ base: unmatchedBase[baseIdx], head: h, similarity: 1 })
  }

  const baseFeatures = new Map()
  const invertedIndex = new Map()
  const indexToken = (token, baseIdx) => {
    let bucket = invertedIndex.get(token)
    if (!bucket) {
      bucket = []
      invertedIndex.set(token, bucket)
    }
    if (bucket.length < 64) {
      bucket.push(baseIdx)
    }
  }

  for (let i = 0; i < unmatchedBase.length; i += 1) {
    if (usedBase.has(i)) {
      continue
    }
    const u = unmatchedBase[i]
    const features = buildFeatureTokens(u)
    baseFeatures.set(i, features)
    if (u.sourceFile) {
      indexToken(`src:${u.sourceFile}`, i)
    }
    for (const anchor of features.anchorSet) {
      indexToken(`a:${anchor}`, i)
    }
    let indexedLines = 0
    for (const line of features.lineSet) {
      if (indexedLines >= 25) {
        break
      }
      indexToken(`l:${line}`, i)
      indexedLines += 1
    }
  }

  const candidatePairs = []
  for (let j = 0; j < unmatchedHead.length; j += 1) {
    if (usedHead.has(j)) {
      continue
    }
    const h = unmatchedHead[j]
    const hFeatures = buildFeatureTokens(h)
    const candidateHits = new Map()
    const recordHits = (token, weight) => {
      const bucket = invertedIndex.get(token)
      if (!bucket) {
        return
      }
      for (const baseIdx of bucket) {
        candidateHits.set(baseIdx, (candidateHits.get(baseIdx) ?? 0) + weight)
      }
    }
    if (h.sourceFile) {
      recordHits(`src:${h.sourceFile}`, 3)
    }
    for (const anchor of hFeatures.anchorSet) {
      recordHits(`a:${anchor}`, 2)
    }
    let probedLines = 0
    for (const line of hFeatures.lineSet) {
      if (probedLines >= 25) {
        break
      }
      recordHits(`l:${line}`, 1)
      probedLines += 1
    }

    const topCandidates = [...candidateHits.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)

    for (const [baseIdx] of topCandidates) {
      const b = unmatchedBase[baseIdx]
      if (!areKindsCompatible(b.kind, h.kind)) {
        continue
      }
      const bFeatures = baseFeatures.get(baseIdx)
      const lineDice = diceSimilarity(bFeatures.lineSet, hFeatures.lineSet)
      const anchorDice = diceSimilarity(bFeatures.anchorSet, hFeatures.anchorSet)
      const sameSource = Boolean(b.sourceFile && b.sourceFile === h.sourceFile)
      const sameChunk = b.chunk === h.chunk

      let score = 0
      if (bFeatures.lineSet.size > 0 && hFeatures.lineSet.size > 0) {
        score =
          bFeatures.anchorSet.size > 0 && hFeatures.anchorSet.size > 0
            ? 0.6 * lineDice + 0.4 * anchorDice
            : lineDice
      } else {
        score = anchorDice
      }
      if (sameSource) {
        score += 0.2
      }
      if (sameChunk) {
        score += 0.05
      }

      const strongAnchorMatch =
        anchorDice >= 0.65 && Math.min(bFeatures.anchorSet.size, hFeatures.anchorSet.size) >= 2
      if (score >= 0.42 || strongAnchorMatch) {
        candidatePairs.push({ baseIdx, headIdx: j, score })
      }
    }
  }

  candidatePairs.sort((a, b) => b.score - a.score)
  for (const pair of candidatePairs) {
    if (usedBase.has(pair.baseIdx) || usedHead.has(pair.headIdx)) {
      continue
    }
    usedBase.add(pair.baseIdx)
    usedHead.add(pair.headIdx)
    changed.push({
      base: unmatchedBase[pair.baseIdx],
      head: unmatchedHead[pair.headIdx],
      similarity: Math.min(1, Number(pair.score.toFixed(3)))
    })
  }

  const removed = unmatchedBase.filter((_, idx) => !usedBase.has(idx))
  const added = unmatchedHead.filter((_, idx) => !usedHead.has(idx))
  return { changed, removed, added }
}

/** Match exact-content items 1-to-1 by hash, preferring same-location matches before moves. */
function subtractExactByHash(baseItems, headItems, getHash, getLocation) {
  const baseByHash = new Map()
  for (let i = 0; i < baseItems.length; i += 1) {
    const hash = getHash(baseItems[i])
    const list = baseByHash.get(hash)
    if (list) {
      list.push(i)
    } else {
      baseByHash.set(hash, [i])
    }
  }

  const matchedBase = new Set()
  const matchedHead = new Set()
  let unchangedCount = 0
  let movedCount = 0

  for (let j = 0; j < headItems.length; j += 1) {
    const head = headItems[j]
    const candidates = baseByHash.get(getHash(head))
    if (!candidates || candidates.length === 0) {
      continue
    }
    const sameLocPos = candidates.findIndex(
      (idx) => !matchedBase.has(idx) && getLocation(baseItems[idx]) === getLocation(head)
    )
    if (sameLocPos !== -1) {
      const baseIdx = candidates.splice(sameLocPos, 1)[0]
      matchedBase.add(baseIdx)
      matchedHead.add(j)
      unchangedCount += 1
    }
  }

  for (let j = 0; j < headItems.length; j += 1) {
    if (matchedHead.has(j)) {
      continue
    }
    const head = headItems[j]
    const candidates = baseByHash.get(getHash(head))
    if (!candidates || candidates.length === 0) {
      continue
    }
    const nextPos = candidates.findIndex((idx) => !matchedBase.has(idx))
    if (nextPos !== -1) {
      const baseIdx = candidates.splice(nextPos, 1)[0]
      matchedBase.add(baseIdx)
      matchedHead.add(j)
      unchangedCount += 1
      movedCount += 1
    }
  }

  return {
    unchangedCount,
    movedCount,
    unmatchedBase: baseItems.filter((_, idx) => !matchedBase.has(idx)),
    unmatchedHead: headItems.filter((_, idx) => !matchedHead.has(idx))
  }
}

export function subtractExactFiles(baseFiles, headFiles) {
  const res = subtractExactByHash(
    baseFiles,
    headFiles,
    (f) => f.normalizedHash,
    (f) => f.canonicalPath
  )
  return {
    unchangedCount: res.unchangedCount,
    movedUnchangedFiles: res.movedCount,
    unmatchedBase: res.unmatchedBase,
    unmatchedHead: res.unmatchedHead
  }
}

export function subtractExactUnits(baseUnits, headUnits) {
  const res = subtractExactByHash(
    baseUnits,
    headUnits,
    (u) => u.canonicalHash,
    (u) => u.chunk
  )
  return {
    unchangedUnits: res.unchangedCount,
    movedUnchangedUnits: res.movedCount,
    unmatchedBase: res.unmatchedBase,
    unmatchedHead: res.unmatchedHead
  }
}
