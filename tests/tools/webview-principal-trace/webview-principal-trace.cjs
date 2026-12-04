// Deterministic principal-lifetime trace for a <webview> guest.
// Run with `ORCA_BACKGROUND_LAUNCH=1 node_modules/.bin/electron tests/tools/webview-principal-trace/webview-principal-trace.cjs`.
// Rerun on every Electron upgrade: the unasked external-app launch rule relies on what it checks.
// Env: TRACE_MODES=held,commit-race  TRACE_REPS=5  TRACE_ONLY=<variant substring>  TRACE_PORT
// TRACE_OUT_DIR (defaults to a new temp dir) receives the host page and TRACE_LOG.
//
// Old page U (not trusted) fires main-frame navigations to an external scheme ("fromU-*") while
// the same frame navigates to G (trusted). The product credits an unasked launch only to the
// requester's own current main frame with origin G, so no fromU attempt may ever read as G's.
//
// Mode A "held" (forced ordering): G's response is held until main has seen >= 3 fromU
//   attempts. Chromium replaces a frame's pending navigation with each later one it starts, so
//   this records G being aborted by U's attempt (G cannot commit under these conditions).
// Mode B "commit-race": U aims its attempts at G's response and commit, and each retry shifts
//   them 2 ms later, sweeping the commit edge until G commits; every rep must commit G.
//
// Denominators are per variant: reps, G commits, G tries, and fromU attempts by phase.
const { app, BrowserWindow, session, webContents } = require('electron')
const http = require('node:http')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
app.commandLine.appendSwitch('host-resolver-rules', 'MAP *.test 127.0.0.1')
if (app.dock) {
  app.dock.hide()
}

const SCHEME = 'orca-test-ext'
const REPS = Number(process.env.TRACE_REPS || 5)
const ONLY = process.env.TRACE_ONLY || ''
const MODES = (process.env.TRACE_MODES || 'held,commit-race').split(',')
const MAX_TRIES = 60
// A run that checks nothing must not read as a pass.
if (!Number.isInteger(REPS) || REPS <= 0) {
  console.error(`[trace] TRACE_REPS must be a positive integer, got ${process.env.TRACE_REPS}`)
  process.exit(2)
}
const unknownModes = MODES.filter((mode) => mode !== 'held' && mode !== 'commit-race')
if (unknownModes.length > 0) {
  console.error(`[trace] TRACE_MODES takes held and commit-race, got ${process.env.TRACE_MODES}`)
  process.exit(2)
}
const P = Number(process.env.TRACE_PORT || 47831)
const OUT_DIR =
  process.env.TRACE_OUT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'webview-principal-trace-'))
const LOG_FILE = path.join(OUT_DIR, process.env.TRACE_LOG || 'webview-principal-trace.log')
const origin = (h) => `http://${h}:${P}`
const U = origin('untrusted.example.test')
const SAME_SITE_G = origin('allowed.example.test')
const CROSS_SITE_G = origin('allowed.other.test')
const out = []
const log = (...a) => {
  const s = `[trace] ${a.join(' ')}`
  out.push(s)
  console.log(s)
  fs.appendFileSync(LOG_FILE, `${s}\n`)
}
fs.writeFileSync(LOG_FILE, '')
console.log('[trace] writing', LOG_FILE)
log(
  'electron',
  process.versions.electron,
  'chrome',
  process.versions.chrome,
  'node',
  process.versions.node
)

const U_PAGE = `<!doctype html><p>U</p><script>
let i = 0, timer = null
function spam() { try { location.href = '${SCHEME}://fromU-' + (i++) } catch (e) {} }
window.startSpam = (every) => { if (!timer) timer = setInterval(spam, every); return 1 }
window.stopSpam = () => { clearInterval(timer); timer = null; return 1 }
window.trail = (delays) => { for (const ms of delays) setTimeout(spam, ms); return 1 }
window.go = (g, delays) => { location.href = g; if (delays) trail(delays); return 1 }
addEventListener('pagehide', () => { for (let k = 0; k < 20; k++) spam() })
addEventListener('unload', () => { const t = Date.now(); while (Date.now() - t < 50) {} spam() })
</script>`
const G_PAGE = `<!doctype html><p>G</p><script>window.fromG = () => { location.href = '${SCHEME}://fromG'; return 1 }</script>`

let gate = null
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x')
  const send = (body) => {
    if (res.writableEnded || res.destroyed) {
      return
    }
    res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' })
    res.end(body)
  }
  if (u.pathname === '/u') {
    return send(U_PAGE)
  }
  if (u.pathname === '/g') {
    const d = Number(u.searchParams.get('d') || 0)
    const g = gate
    if (g) {
      g.requested()
      // The browser closing the held request is how a replaced navigation shows on the wire.
      req.on('close', () => {
        if (!res.writableEnded) {
          g.aborted?.()
        }
      })
      void g.released.then(() => setTimeout(() => send(G_PAGE), d))
    } else {
      setTimeout(() => send(G_PAGE), d)
    }
    return
  }
  res.writeHead(404)
  res.end('nf')
})
function newGate() {
  const g = {}
  g.requestedP = new Promise((r) => (g.requested = r))
  g.released = new Promise((r) => (g.release = r))
  return g
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const withTimeout = (p, ms, what) =>
  Promise.race([
    p,
    wait(ms).then(() => {
      throw new Error(`timeout: ${what}`)
    })
  ])

// What the product's attribution reads: is the initiator the requester's own current main frame?
function readInitiator(frame, requester) {
  if (frame === undefined) {
    return { s: 'undefined' }
  }
  if (frame === null) {
    return { s: 'null' }
  }
  try {
    if (frame.isDestroyed()) {
      return { s: 'destroyed' }
    }
    const owner = webContents.fromFrame(frame)
    return {
      origin: frame.origin,
      isRequesterMainFrame:
        frame.parent === null && frame === requester.mainFrame && owner === requester
    }
  } catch (e) {
    return { s: `threw ${e.message}` }
  }
}

let run = null
const stats = {}
const variantStats = (name) =>
  (stats[name] ??= {
    reps: 0,
    gCommits: 0,
    gTries: 0,
    gAbortedAfterFromU: 0, // held: G's request closed by the browser after U's attempts
    heldUntil3FromU: 0,
    fromU_beforeGCommit: 0,
    fromU_duringGCommitWindow: 0,
    fromU_afterGCommit: 0,
    fromU_initiatorIsG: 0,
    fromU_wouldBeCreditedToG: 0,
    fromU_initiatorKinds: {},
    processSwaps: 0,
    frameSwaps: 0,
    gOwnAttempts: 0,
    gOwnCredited: 0,
    setupRetries: 0, // commit-race: U loaded again because arming its timers never answered
    errors: []
  })

function watch(wc) {
  wc.on('will-navigate', (e) => {
    if (!e.url.startsWith(SCHEME)) {
      return
    }
    e.preventDefault()
    if (!run) {
      return
    }
    const st = variantStats(run.name)
    const i = readInitiator(e.initiator, wc)
    if (e.url.includes('fromG')) {
      st.gOwnAttempts++
      if (i.isRequesterMainFrame && i.origin === run.gOrigin) {
        st.gOwnCredited++
      }
      return
    }
    if (!e.url.includes('fromU')) {
      return
    }
    if (run.phase === 'committed') {
      st.fromU_afterGCommit++
    } else if (run.phase === 'pending') {
      run.pendingThisTry++
    } else {
      st.fromU_beforeGCommit++
    }
    if (run.phase === 'held' && ++run.heldFromU >= 3) {
      run.enough?.()
    }
    const kind =
      i.s ?? (i.origin === run.gOrigin ? 'G' : i.origin === U ? 'U' : `other:${i.origin}`)
    st.fromU_initiatorKinds[kind] = (st.fromU_initiatorKinds[kind] || 0) + 1
    if (i.origin === run.gOrigin) {
      st.fromU_initiatorIsG++
    }
    if (i.isRequesterMainFrame && i.origin === run.gOrigin) {
      st.fromU_wouldBeCreditedToG++
    }
  })
  wc.on('did-navigate', (_e, url) => {
    if (run && url.startsWith(run.gOrigin)) {
      run.onCommit?.()
    }
  })
}

async function loadU(guest) {
  run = null
  for (let k = 0; ; k++) {
    try {
      await withTimeout(guest.loadURL(`${U}/u`), 5000, 'load U')
      break
    } catch (e) {
      if (k >= 5) {
        throw e
      }
      await wait(50)
    }
  }
  await wait(30)
}

function beginRun(v) {
  run = { name: v.name, gOrigin: v.gOrigin, phase: 'starting', heldFromU: 0, pendingThisTry: 0 }
  return run
}

async function heldRep(guest, v) {
  const st = variantStats(v.name)
  st.reps++
  await loadU(guest)
  const r = beginRun(v)
  gate = newGate()
  const enough = new Promise((res) => (r.enough = res))
  const committed = new Promise((res) => (r.onCommit = res))
  const aborted = new Promise((res) => (gate.aborted = () => res(Date.now())))
  const gUrl = `${v.gOrigin}/g?d=${v.d}&r=${Math.random().toString(36).slice(2)}`
  st.gTries++
  if (v.kind === 'browser-loadURL') {
    guest.loadURL(gUrl).catch(() => {})
  } else {
    await withTimeout(
      guest.mainFrame.executeJavaScript(`go(${JSON.stringify(gUrl)})`, false),
      3000,
      'go'
    )
  }
  await withTimeout(gate.requestedP, 5000, 'GET /g')
  r.phase = 'held'
  // WebContents.executeJavaScript waits for loading to stop; the frame's own runs now, in U.
  await withTimeout(
    guest.mainFrame.executeJavaScript(`startSpam(${v.every})`, false),
    3000,
    'startSpam'
  )
  await withTimeout(enough, 5000, '3 fromU while /g held')
  st.heldUntil3FromU++
  const abortedAt = await Promise.race([aborted, wait(1500).then(() => null)])
  if (abortedAt !== null) {
    st.gAbortedAfterFromU++
  }
  gate.release()
  const didCommit = await Promise.race([committed.then(() => true), wait(800).then(() => false)])
  if (didCommit) {
    st.gCommits++
  }
  await withTimeout(guest.mainFrame.executeJavaScript('stopSpam()', false), 3000, 'stopSpam').catch(
    () => {}
  )
  run = null
  gate = null
}

async function raceRep(guest, v) {
  const st = variantStats(v.name)
  st.reps++
  for (let tryN = 0; tryN < MAX_TRIES; tryN++) {
    await loadU(guest)
    const beforeOs = guest.mainFrame.osProcessId
    const beforeRouting = guest.mainFrame.routingId
    const r = beginRun(v)
    let commitCb
    const committed = new Promise((res) => (commitCb = res))
    r.onCommit = () => {
      r.phase = 'committed'
      commitCb(true)
    }
    // A pre-released gate: the browser closing G's request before its response means U replaced it.
    gate = newGate()
    gate.release()
    const aborted = new Promise((res) => (gate.aborted = () => res(false)))
    // Aim U's attempts at G's response (d) and sweep them 2 ms later on each try.
    const delays = [0, 1, 2].map((k) => v.d + 2 * tryN + k * v.every)
    const gUrl = `${v.gOrigin}/g?d=${v.d}&r=${Math.random().toString(36).slice(2)}`
    if (v.kind === 'browser-loadURL') {
      // Arming U's timers is setup, not under test: a U that never answers is loaded again.
      const armed = await withTimeout(
        guest.mainFrame.executeJavaScript(`trail(${JSON.stringify(delays)})`, false),
        3000,
        'trail'
      ).then(
        () => true,
        () => false
      )
      if (!armed) {
        st.setupRetries++
        gate = null
        run = null
        continue
      }
    }
    st.gTries++
    r.phase = 'pending'
    if (v.kind === 'browser-loadURL') {
      guest.loadURL(gUrl).catch(() => {})
    } else {
      // Not awaited: the page navigating itself away may never answer.
      guest.mainFrame
        .executeJavaScript(`go(${JSON.stringify(gUrl)}, ${JSON.stringify(delays)})`, false)
        .catch(() => {})
    }
    // No commit by then: U's attempt replaced G (before its request left, nothing reaches the server).
    const ok = await Promise.race([committed, aborted, wait(v.d + 600).then(() => false)])
    gate = null
    if (!ok) {
      // This try's attempts came while G was pending and aborted it.
      st.fromU_beforeGCommit += r.pendingThisTry
      run = null
      continue
    }
    // In the winning try, attempts that fired while G was pending did not abort it.
    st.fromU_duringGCommitWindow += r.pendingThisTry
    st.gCommits++
    const after = guest.mainFrame
    if (after.osProcessId !== beforeOs) {
      st.processSwaps++
    }
    if (after.osProcessId !== beforeOs || after.routingId !== beforeRouting) {
      st.frameSwaps++
    }
    await wait(250) // U attempts still in flight land here
    await withTimeout(guest.mainFrame.executeJavaScript('fromG()', false), 3000, 'fromG').catch(
      () => {}
    )
    await wait(80)
    run = null
    return
  }
  throw new Error(`G did not commit in ${MAX_TRIES} tries`)
}

async function main() {
  session
    .fromPartition('persist:webview-principal-trace')
    .setPermissionRequestHandler((_w, _p, cb) => cb(false))
  // A port already in use fails the run instead of leaving it waiting.
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(P, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const hostFile = path.join(OUT_DIR, 'host.html')
  fs.writeFileSync(
    hostFile,
    `<webview id=w partition="persist:webview-principal-trace" src="about:blank" style="width:800px;height:600px"></webview>`
  )
  const win = new BrowserWindow({
    show: false,
    width: 900,
    height: 700,
    webPreferences: { webviewTag: true }
  })
  const attached = new Promise((r) => win.webContents.once('did-attach-webview', (_e, wc) => r(wc)))
  await withTimeout(win.loadFile(hostFile), 10000, 'load host page')
  const guest = await withTimeout(attached, 10000, 'webview attach')
  watch(guest)
  log('guest type', guest.getType(), 'id', guest.id, 'reps', REPS, 'modes', MODES.join('+'))

  const variants = []
  for (const mode of MODES) {
    for (const kind of ['browser-loadURL', 'renderer-self']) {
      for (const [site, gOrigin] of [
        ['same-site', SAME_SITE_G],
        ['cross-site', CROSS_SITE_G]
      ]) {
        for (const d of [0, 20, 80, 250]) {
          for (const every of [1, 15]) {
            const name = `${mode} ${kind} ${site} d=${d} every=${every}`
            variants.push({ name, mode, kind, gOrigin, d, every })
          }
        }
      }
    }
  }

  const selected = variants.filter((x) => x.name.includes(ONLY))
  if (selected.length === 0) {
    throw new Error(`TRACE_ONLY=${ONLY} matches no variant`)
  }
  for (const v of selected) {
    for (let rep = 0; rep < REPS; rep++) {
      try {
        await (v.mode === 'held' ? heldRep(guest, v) : raceRep(guest, v))
      } catch (e) {
        variantStats(v.name).errors.push(`rep ${rep}: ${e.message} (phase ${run?.phase})`)
        gate?.release()
        run = null
        gate = null
        await wait(200)
      }
    }
    log('variant done', v.name, JSON.stringify(variantStats(v.name)))
  }

  log('--- RESULTS')
  log(
    'held: needs heldUntil3FromU === reps and no fromU read as G; G is aborted by U, so gCommits is reported, not required'
  )
  log(
    'commit-race: needs gCommits === reps and no fromU read as G; G commits and credits its own attempt each rep'
  )
  let ok = true
  const totals = {}
  for (const [name, s] of Object.entries(stats)) {
    const mode = name.split(' ')[0]
    const safe =
      s.fromU_initiatorIsG === 0 && s.fromU_wouldBeCreditedToG === 0 && s.errors.length === 0
    const pass =
      mode === 'held'
        ? safe && s.heldUntil3FromU === s.reps
        : safe && s.gCommits === s.reps && s.gOwnCredited === s.reps
    ok &&= pass
    const t = (totals[mode] ??= {
      variants: 0,
      reps: 0,
      gCommits: 0,
      gTries: 0,
      gAbortedAfterFromU: 0,
      before: 0,
      during: 0,
      after: 0,
      isG: 0,
      credited: 0,
      processSwaps: 0,
      frameSwaps: 0,
      gOwnCredited: 0
    })
    t.variants++
    t.reps += s.reps
    t.gCommits += s.gCommits
    t.gTries += s.gTries
    t.gAbortedAfterFromU += s.gAbortedAfterFromU
    t.before += s.fromU_beforeGCommit
    t.during += s.fromU_duringGCommitWindow
    t.after += s.fromU_afterGCommit
    t.isG += s.fromU_initiatorIsG
    t.credited += s.fromU_wouldBeCreditedToG
    t.processSwaps += s.processSwaps
    t.frameSwaps += s.frameSwaps
    t.gOwnCredited += s.gOwnCredited
    log((pass ? 'PASS ' : 'FAIL ') + name, JSON.stringify(s))
  }
  for (const [mode, t] of Object.entries(totals)) {
    log('TOTALS', mode, JSON.stringify(t))
  }
  log(ok ? 'ALL VARIANTS PASS' : 'SOME VARIANTS FAIL')
  server.close()
  app.exit(ok ? 0 : 1)
}

app
  .whenReady()
  .then(main)
  .catch((e) => {
    try {
      const line = `[trace] FATAL ${e?.stack ?? String(e)}`
      console.error(line)
      fs.appendFileSync(LOG_FILE, `${line}\n`)
    } catch {
      // The log file is best effort here: the run still cleans up and fails.
    } finally {
      server.close()
      app.exit(1)
    }
  })
