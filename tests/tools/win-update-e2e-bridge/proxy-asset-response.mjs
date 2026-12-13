// HTTP range and fault-injected stalled asset streaming helpers for the E2E MITM proxy.

import { createReadStream, statSync } from 'node:fs'

function parseSingleRangeHeader(rangeHeader, totalSize) {
  const raw = String(rangeHeader).trim()
  if (!raw.toLowerCase().startsWith('bytes=')) {
    return { kind: 'invalid' }
  }
  const spec = raw.slice('bytes='.length).trim()
  if (spec.includes(',')) {
    return { kind: 'multi' }
  }
  const match = /^(\d*)-(\d*)$/.exec(spec)
  if (!match || (match[1] === '' && match[2] === '')) {
    return { kind: 'invalid' }
  }
  let start
  let end
  if (match[1] === '') {
    const suffixLength = Number(match[2])
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return { kind: 'unsatisfiable' }
    }
    start = Math.max(0, totalSize - suffixLength)
    end = totalSize - 1
  } else {
    start = Number(match[1])
    end = match[2] === '' ? totalSize - 1 : Math.min(Number(match[2]), totalSize - 1)
  }
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start >= totalSize ||
    end < start
  ) {
    return { kind: 'unsatisfiable' }
  }
  return { kind: 'ok', start, end }
}

export function serveBufferOrFile({
  req,
  res,
  asset,
  contentType,
  record,
  stallAfterBytes = null,
  trackStalledResponse = null,
  throttleSeconds = null
}) {
  const isHead = req.method === 'HEAD'
  const totalSize =
    asset.content !== undefined ? Buffer.byteLength(asset.content) : statSync(asset.filePath).size
  const rangeHeader = req.headers.range

  if (!isHead && stallAfterBytes !== null && totalSize > 1) {
    const initialBytes = Math.max(1, Math.min(stallAfterBytes, totalSize - 1))
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': String(totalSize),
      'Accept-Ranges': 'bytes'
    })
    record(200, initialBytes, { stalled: true })
    trackStalledResponse?.(res)
    if (asset.content !== undefined) {
      const buf = Buffer.isBuffer(asset.content)
        ? asset.content
        : Buffer.from(asset.content, 'utf8')
      res.write(buf.subarray(0, initialBytes))
    } else {
      const stream = createReadStream(asset.filePath, { start: 0, end: initialBytes - 1 })
      stream.on('data', (chunk) => !res.destroyed && res.write(chunk))
      stream.on('error', () => !res.destroyed && res.destroy())
    }
    return
  }

  if (rangeHeader) {
    const parsed = parseSingleRangeHeader(rangeHeader, totalSize)
    if (parsed.kind === 'multi') {
      record(501, 0)
      res.writeHead(501, { 'Content-Type': 'text/plain' })
      res.end('Multi-range requests are not supported')
      return
    }
    if (parsed.kind !== 'ok') {
      record(416, 0)
      res.writeHead(416, { 'Content-Range': `bytes */${totalSize}` })
      res.end()
      return
    }
    const { start, end } = parsed
    const chunkLen = end - start + 1
    res.writeHead(206, {
      'Content-Type': contentType,
      'Content-Length': String(chunkLen),
      'Content-Range': `bytes ${start}-${end}/${totalSize}`,
      'Accept-Ranges': 'bytes'
    })
    if (isHead) {
      record(206, 0)
      res.end()
      return
    }
    record(206, chunkLen)
    if (asset.content !== undefined) {
      const buf = Buffer.isBuffer(asset.content)
        ? asset.content
        : Buffer.from(asset.content, 'utf8')
      res.end(buf.subarray(start, end + 1))
    } else {
      createReadStream(asset.filePath, { start, end }).pipe(res)
    }
    return
  }

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': String(totalSize),
    'Accept-Ranges': 'bytes'
  })
  if (isHead) {
    record(200, 0)
    res.end()
    return
  }
  record(200, totalSize)
  if (asset.content !== undefined) {
    res.end(asset.content)
  } else if (throttleSeconds) {
    // Paced full download so a local transfer shows real progress on screen.
    const bytesPerMs = totalSize / (throttleSeconds * 1000)
    const startedAt = Date.now()
    let sent = 0
    const stream = createReadStream(asset.filePath, { highWaterMark: 256 * 1024 })
    stream.on('data', (chunk) => {
      sent += chunk.length
      res.write(chunk)
      const aheadMs = sent / bytesPerMs - (Date.now() - startedAt)
      if (aheadMs > 20) {
        stream.pause()
        setTimeout(() => stream.resume(), aheadMs)
      }
    })
    stream.on('end', () => res.end())
    stream.on('error', () => res.destroy())
    res.on('close', () => stream.destroy())
  } else {
    createReadStream(asset.filePath).pipe(res)
  }
}
