// Named-pipe RPC client for verifying and driving the automatically NSIS-relaunched Orca.exe process
// directly via <userDataDir>/orca-runtime.json without killing or re-launching under Playwright.

import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'

export function readRuntimeMetadata(userDataDir) {
  const metaPath = path.join(userDataDir, 'orca-runtime.json')
  if (!existsSync(metaPath)) {
    return null
  }
  try {
    const parsed = JSON.parse(readFileSync(metaPath, 'utf8'))
    if (
      !parsed ||
      typeof parsed.runtimeId !== 'string' ||
      typeof parsed.authToken !== 'string' ||
      !Array.isArray(parsed.transports)
    ) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

export function findNamedPipeEndpoint(metadata) {
  const transport = metadata?.transports?.find(
    (t) => t && (t.kind === 'named-pipe' || t.kind === 'unix') && typeof t.endpoint === 'string'
  )
  return transport?.endpoint ?? null
}

/** Send one newline-delimited JSON-RPC request over Orca's local named-pipe transport. */
export function sendRuntimeRpc(metadata, method, params = undefined, timeoutMs = 30_000) {
  const endpoint = findNamedPipeEndpoint(metadata)
  if (!endpoint) {
    return Promise.reject(new Error('No named-pipe transport found in orca-runtime.json'))
  }
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(endpoint)
    const requestId = randomUUID()
    let settled = false
    let buf = ''

    const timer = setTimeout(() => {
      if (settled) {
        return
      }
      settled = true
      socket.destroy()
      reject(new Error(`Runtime RPC '${method}' timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    const finish = (err, result) => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      socket.end()
      if (err) {
        reject(err)
      } else {
        resolve(result)
      }
    }

    socket.setEncoding('utf8')
    socket.once('error', (err) => finish(err))
    socket.once('close', () => finish(new Error(`Runtime RPC '${method}' closed before reply`)))

    socket.on('data', (chunk) => {
      buf += chunk
      let nl = buf.indexOf('\n')
      while (nl !== -1 && !settled) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        nl = buf.indexOf('\n')
        if (!line) {
          continue
        }
        let frame
        try {
          frame = JSON.parse(line)
        } catch {
          finish(
            new Error(`Invalid JSON frame from runtime RPC '${method}': ${line.slice(0, 120)}`)
          )
          return
        }
        if (frame && frame._keepalive === true) {
          timer.refresh()
          continue
        }
        if (frame?.id !== requestId) {
          finish(new Error(`Mismatched RPC response id for '${method}'`))
          return
        }
        if (frame.ok === false) {
          const msg = frame.error?.message ?? JSON.stringify(frame.error ?? frame)
          finish(new Error(`Runtime RPC '${method}' failed: ${msg}`))
          return
        }
        finish(null, frame.result)
        return
      }
    })

    socket.on('connect', () => {
      const payload = {
        id: requestId,
        authToken: metadata.authToken,
        method,
        ...(params !== undefined ? { params } : {})
      }
      socket.write(`${JSON.stringify(payload)}\n`)
    })
  })
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Poll the automatically NSIS-relaunched process via orca-runtime.json until:
 * - pid !== oldPid and runtimeId !== oldRuntimeId
 * - OS process matches expectedExePath
 * - status.get returns appVersion === expectedVersion, graphStatus === 'ready', desktopWindowStatus === 'available'
 * - repo.list confirms the persisted profile marker repo is loaded
 * - process stays alive for 4s (fail hard on early exit)
 */
export async function waitForAutoRelaunchedRuntime({
  userDataDir,
  oldPid,
  oldRuntimeId = null,
  expectedVersion,
  expectedExePath,
  expectedMarkerRepoName = null,
  listOrcaProcesses,
  isPidAlive,
  timeoutMs = 180_000
}) {
  const deadline = Date.now() + timeoutMs
  let lastReason = 'waiting for orca-runtime.json'

  while (Date.now() < deadline) {
    const meta = readRuntimeMetadata(userDataDir)
    if (!meta || !Number.isInteger(meta.pid) || meta.pid === oldPid) {
      lastReason = `runtime metadata not updated yet (pid=${meta?.pid ?? 'none'}, oldPid=${oldPid})`
      await sleep(750)
      continue
    }
    if (oldRuntimeId && meta.runtimeId === oldRuntimeId) {
      lastReason = `runtimeId still equals oldRuntimeId (${oldRuntimeId})`
      await sleep(750)
      continue
    }
    if (!isPidAlive(meta.pid)) {
      lastReason = `new runtime pid ${meta.pid} is not alive`
      await sleep(750)
      continue
    }

    const liveProcs = listOrcaProcesses()
    const mainProc = liveProcs.find(
      (p) =>
        p.ProcessId === meta.pid &&
        p.Name === 'Orca.exe' &&
        p.ExecutablePath &&
        path.normalize(p.ExecutablePath).toLowerCase() ===
          path.normalize(expectedExePath).toLowerCase()
    )
    if (!mainProc) {
      lastReason = `pid ${meta.pid} does not match expected executable ${expectedExePath}`
      await sleep(750)
      continue
    }

    let status
    try {
      status = await sendRuntimeRpc(meta, 'status.get', {}, 15_000)
    } catch (err) {
      lastReason = `status.get failed on pid ${meta.pid}: ${err.message}`
      await sleep(750)
      continue
    }

    if (status?.appVersion !== expectedVersion) {
      throw new Error(
        `Automatically relaunched process (pid=${meta.pid}) reported wrong appVersion '${status?.appVersion}', expected '${expectedVersion}'`
      )
    }
    if (status?.graphStatus !== 'ready' || status?.desktopWindowStatus !== 'available') {
      lastReason = `renderer not ready yet on pid ${meta.pid} (graphStatus=${status?.graphStatus}, window=${status?.desktopWindowStatus})`
      await sleep(750)
      continue
    }

    let repos = []
    try {
      const repoRes = await sendRuntimeRpc(meta, 'repo.list', {}, 15_000)
      repos = Array.isArray(repoRes?.repos) ? repoRes.repos : []
    } catch (err) {
      lastReason = `repo.list failed on pid ${meta.pid}: ${err.message}`
      await sleep(750)
      continue
    }

    if (
      expectedMarkerRepoName &&
      !repos.some((r) => r && r.displayName === expectedMarkerRepoName)
    ) {
      throw new Error(
        `Persisted profile marker repo '${expectedMarkerRepoName}' missing after automatic relaunch on pid ${meta.pid}; repos=${JSON.stringify(repos.map((r) => r?.displayName))}`
      )
    }

    // Wait for deferred updater initialization (main-window-updater.ts) before returning ready for RPC.
    let updaterSnap
    try {
      updaterSnap = await sendRuntimeRpc(meta, 'updater.getStatus', null, 15_000)
    } catch (err) {
      lastReason = `updater.getStatus failed on pid ${meta.pid}: ${err.message}`
      await sleep(750)
      continue
    }
    if (!updaterSnap || updaterSnap.support?.automatic !== true) {
      lastReason = `updater not initialized yet on pid ${meta.pid}: ${JSON.stringify(updaterSnap?.support)}`
      await sleep(750)
      continue
    }

    // Confirm the automatically relaunched process stays healthy for 4 seconds (fail hard on early crash).
    await sleep(4_000)
    if (!isPidAlive(meta.pid)) {
      throw new Error(
        `Automatically relaunched Orca.exe (pid=${meta.pid}, version=${expectedVersion}) exited early within 4s of becoming ready`
      )
    }
    const recheck = await sendRuntimeRpc(meta, 'status.get', {}, 15_000)
    if (recheck?.appVersion !== expectedVersion || recheck?.graphStatus !== 'ready') {
      throw new Error(
        `Automatically relaunched process degraded after 4s: ${JSON.stringify(recheck)}`
      )
    }

    return {
      metadata: meta,
      pid: meta.pid,
      runtimeId: meta.runtimeId,
      status: recheck,
      updaterSupport: updaterSnap.support,
      repos,
      aliveAfter4s: true
    }
  }

  const liveAtTimeout = listOrcaProcesses().map((p) => ({
    pid: p.ProcessId,
    name: p.Name,
    exe: p.ExecutablePath
  }))
  const metaExists = existsSync(path.join(userDataDir, 'orca-runtime.json'))
  throw new Error(
    `Timed out waiting for automatically relaunched Orca (${expectedVersion}): ${lastReason} [userDataDir=${userDataDir}, runtimeFileExists=${metaExists}, liveProcs=${JSON.stringify(liveAtTimeout)}]`
  )
}

/** Drive updater.check directly on the automatically relaunched process via named-pipe RPC. */
export async function driveRpcUpdaterCheck(metadata, options = {}, timeoutMs = 90_000) {
  const initial = await sendRuntimeRpc(metadata, 'updater.check', options, 30_000)
  const events = [{ ts: Date.now(), status: initial?.status }]
  const deadline = Date.now() + timeoutMs
  let sawChecking = initial?.status?.state === 'checking'

  while (Date.now() < deadline) {
    const snap = await sendRuntimeRpc(metadata, 'updater.getStatus', null, 15_000)
    const st = snap?.status
    if (st && JSON.stringify(st) !== JSON.stringify(events.at(-1)?.status)) {
      events.push({ ts: Date.now(), status: st })
    }
    if (st?.state === 'checking') {
      sawChecking = true
    } else if (
      st &&
      (st.state === 'available' ||
        st.state === 'not-available' ||
        st.state === 'downloaded' ||
        st.state === 'error')
    ) {
      if (sawChecking || st.state === 'available' || st.state === 'error') {
        return { timedOut: false, status: st, events, snapshot: snap }
      }
      // Wait briefly if state settled synchronously before polling saw 'checking'.
      await sleep(1_500)
      const confirm = await sendRuntimeRpc(metadata, 'updater.getStatus', null, 15_000)
      if (confirm?.status?.state !== 'checking') {
        return { timedOut: false, status: confirm?.status, events, snapshot: confirm }
      }
      sawChecking = true
    }
    await sleep(500)
  }

  const last = await sendRuntimeRpc(metadata, 'updater.getStatus', null, 15_000).catch(() => null)
  return { timedOut: true, status: last?.status ?? null, events, snapshot: last }
}

/** Drive updater.download directly on the automatically relaunched process via named-pipe RPC. */
export async function driveRpcUpdaterDownload(metadata, timeoutMs = 240_000) {
  const initial = await sendRuntimeRpc(metadata, 'updater.download', null, 30_000)
  const events = [{ ts: Date.now(), status: initial?.status }]
  const deadline = Date.now() + timeoutMs

  while (Date.now() < deadline) {
    const snap = await sendRuntimeRpc(metadata, 'updater.getStatus', null, 15_000)
    const st = snap?.status
    if (st && JSON.stringify(st) !== JSON.stringify(events.at(-1)?.status)) {
      events.push({ ts: Date.now(), status: st })
    }
    if (st?.state === 'downloaded' || st?.state === 'error') {
      return { timedOut: false, status: st, events, snapshot: snap }
    }
    await sleep(500)
  }

  const last = await sendRuntimeRpc(metadata, 'updater.getStatus', null, 15_000).catch(() => null)
  return { timedOut: true, status: last?.status ?? null, events, snapshot: last }
}

/** Drive updater.install directly on the automatically relaunched process via named-pipe RPC. */
export async function driveRpcUpdaterInstall(metadata, expectedVersion) {
  return sendRuntimeRpc(
    metadata,
    'updater.install',
    expectedVersion ? { expectedVersion } : {},
    30_000
  )
}
