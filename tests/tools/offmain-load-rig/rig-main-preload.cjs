// Loaded into Electron main with `electron -r` (the rig passes it); a no-op in any other process.
// Records entry-point spans, focused-terminal timestamps, GC, loop delay and CPU/allocation profiles per window.
'use strict'

if (process.type === 'browser' && process.env.ORCA_OFFMAIN_RIG_OUT) {
  installOffmainRig(process.env.ORCA_OFFMAIN_RIG_OUT, process.env.ORCA_OFFMAIN_RIG_SPANS === '1')
}

function installOffmainRig(outDir, spansOn) {
  const fs = require('node:fs')
  const path = require('node:path')
  const net = require('node:net')
  const util = require('node:util')
  const timers = require('node:timers')
  const childProcess = require('node:child_process')
  const inspector = require('node:inspector')
  const { performance, PerformanceObserver, monitorEventLoopDelay } = require('node:perf_hooks')

  const hr = () => Number(process.hrtime.bigint() / 1000n)
  // Unwrapped, so the gap tracker's own ticks are not recorded as timer spans.
  const rawSetInterval = setInterval
  const rawClearInterval = clearInterval
  // perf_hooks ms -> hrtime us, for GC entries.
  const perfToHrUs = hr() - performance.now() * 1000
  const epochAtHr = { hrUs: hr(), epochMs: performance.timeOrigin + performance.now() }

  const state = {
    recording: false,
    spanRecording: false,
    window: null,
    spans: [],
    focus: { ptyId: null, tokens: [] },
    inputs: [],
    echoes: [],
    daemonWrites: [],
    gc: [],
    loopDelay: null,
    stallTimer: null
  }
  const span = (kind, label, start, extra) => {
    state.spans.push(
      extra ? [kind, label, start, hr() - start, extra] : [kind, label, start, hr() - start]
    )
  }
  const includesFocus = (chunk) => {
    if (state.focus.tokens.length === 0 || chunk == null) {
      return false
    }
    for (const token of state.focus.tokens) {
      if (
        typeof chunk === 'string'
          ? chunk.includes(token)
          : Buffer.isBuffer(chunk) && chunk.includes(token)
      ) {
        return true
      }
    }
    return false
  }

  if (spansOn) {
    // Sockets: daemon client, relay and provider pipes, child stdio.
    const socketEmit = net.Socket.prototype.emit
    net.Socket.prototype.emit = function (event, ...args) {
      if (event !== 'data' || !state.spanRecording) {
        return socketEmit.call(this, event, ...args)
      }
      const start = hr()
      try {
        return socketEmit.call(this, event, ...args)
      } finally {
        span('sock', socketLabel(this), start, includesFocus(args[0]) ? 1 : 0)
      }
    }
    const socketConnect = net.Socket.prototype.connect
    net.Socket.prototype.connect = function (...args) {
      const first = args[0]
      const target =
        typeof first === 'string'
          ? first
          : (first?.path ?? (first?.port ? `tcp:${first.port}` : null))
      if (target && !this.__rigLabel) {
        this.__rigLabel = `connect:${path.basename(String(target))}`
      }
      return socketConnect.apply(this, args)
    }
    const socketWrite = net.Socket.prototype.write
    net.Socket.prototype.write = function (chunk, ...rest) {
      if (state.recording && state.focus.tokens.length > 0 && includesFocus(chunk)) {
        state.daemonWrites.push([
          hr(),
          socketLabel(this),
          typeof chunk === 'string' ? chunk.length : (chunk?.length ?? 0)
        ])
      }
      return socketWrite.call(this, chunk, ...rest)
    }
    const spawnChild = childProcess.ChildProcess.prototype.spawn
    childProcess.ChildProcess.prototype.spawn = function (options) {
      const result = spawnChild.call(this, options)
      const name = `child:${path.basename(String(options?.file ?? 'unknown'))}`
      for (const stream of [this.stdout, this.stderr, ...(this.stdio ?? [])]) {
        if (stream && !stream.__rigLabel) {
          stream.__rigLabel = name
        }
      }
      return result
    }

    // Timers, wrapped before any app code schedules one.
    const wrapTimer = (kind, original) => {
      const wrapped = function (callback, ...rest) {
        if (typeof callback !== 'function') {
          return original.call(this, callback, ...rest)
        }
        const label = callback.name || 'anonymous'
        return original.call(
          this,
          function (...args) {
            if (!state.spanRecording) {
              return callback.apply(this, args)
            }
            const start = hr()
            try {
              return callback.apply(this, args)
            } finally {
              span(kind, label, start)
            }
          },
          ...rest
        )
      }
      if (original[util.promisify.custom]) {
        Object.defineProperty(wrapped, util.promisify.custom, {
          value: original[util.promisify.custom]
        })
      }
      return wrapped
    }
    for (const [kind, name] of [
      ['timeout', 'setTimeout'],
      ['interval', 'setInterval'],
      ['immediate', 'setImmediate']
    ]) {
      const original = globalThis[name]
      const wrapped = wrapTimer(kind, original)
      globalThis[name] = wrapped
      timers[name] = wrapped
    }
  }

  function socketLabel(socket) {
    if (socket.__rigLabel) {
      return socket.__rigLabel
    }
    const handle = socket._handle
    const fd = handle && typeof handle.fd === 'number' ? handle.fd : -1
    socket.__rigLabel = `${handle?.constructor?.name ?? 'socket'}:fd${fd}`
    return socket.__rigLabel
  }

  // Electron's module only exists once its own init ran; app code requires it right after this preload.
  let electronWrapped = false
  const wrapElectron = () => {
    if (electronWrapped) {
      return
    }
    let electron
    try {
      electron = require('electron')
    } catch {
      return
    }
    if (!electron?.ipcMain || !electron?.app) {
      return
    }
    electronWrapped = true
    const { ipcMain, app } = electron
    const ipcEmit = ipcMain.emit
    ipcMain.emit = function (channel, ...args) {
      if (channel === 'pty:write' && state.recording && args[1]?.id === state.focus.ptyId) {
        state.inputs.push([hr(), String(args[1].data ?? '')])
      }
      if (!state.spanRecording) {
        return ipcEmit.call(this, channel, ...args)
      }
      const start = hr()
      try {
        return ipcEmit.call(this, channel, ...args)
      } finally {
        span(
          'ipc',
          String(channel),
          start,
          channel === 'pty:write' && args[1]?.id === state.focus.ptyId ? 1 : 0
        )
      }
    }
    const handlers = ipcMain._invokeHandlers
    if (spansOn && handlers instanceof Map) {
      const wrapHandler = (channel, handler) => {
        if (handler.__rigWrapped) {
          return handler
        }
        const wrapped = function (event, ...args) {
          if (!state.spanRecording) {
            return handler.call(this, event, ...args)
          }
          const start = hr()
          let result
          try {
            result = handler.call(this, event, ...args)
            return result
          } finally {
            // Only the synchronous part runs on this entry; awaited work shows as later ticks.
            span('invoke', String(channel), start)
          }
        }
        wrapped.__rigWrapped = true
        return wrapped
      }
      const set = handlers.set.bind(handlers)
      handlers.set = (channel, handler) => set(channel, wrapHandler(channel, handler))
      for (const [channel, handler] of handlers) {
        set(channel, wrapHandler(channel, handler))
      }
    }
    const wrapContents = (contents) => {
      if (contents.__rigWrapped) {
        return
      }
      contents.__rigWrapped = true
      const send = contents.send
      contents.send = function (channel, ...args) {
        if (channel === 'pty:data' && state.recording && args[0]?.id === state.focus.ptyId) {
          state.echoes.push([hr(), String(args[0].data ?? '')])
        }
        return send.call(this, channel, ...args)
      }
    }
    app.on('web-contents-created', (_event, contents) => wrapContents(contents))
    // A hidden background copy gets App Nap on macOS, which starved libuv for 0.4-0.8 s at a time; a user typing
    // into Orca has it frontmost, so the rig opts out unless asked to keep the nap (for an A/B).
    if (process.env.ORCA_OFFMAIN_RIG_ALLOW_APP_NAP !== '1') {
      app.once('ready', () => {
        state.appNapBlocker = electron.powerSaveBlocker.start('prevent-app-suspension')
      })
    }
  }
  wrapElectron()
  // Fallback if the module was not ready during preload.
  const Module = require('node:module')
  const load = Module._load
  Module._load = function (request, ...rest) {
    const result = load.call(this, request, ...rest)
    if (!electronWrapped && request === 'electron') {
      wrapElectron()
    }
    return result
  }

  const gcObserver = new PerformanceObserver((list) => {
    if (!state.spanRecording) {
      return
    }
    for (const entry of list.getEntries()) {
      state.gc.push([
        Math.round(perfToHrUs + entry.startTime * 1000),
        Math.round(entry.duration * 1000),
        entry.detail?.kind ?? entry.kind ?? 0
      ])
    }
  })
  gcObserver.observe({ entryTypes: ['gc'] })

  const session = new inspector.Session()
  session.connect()
  const post = (method, params) =>
    new Promise((resolve, reject) =>
      session.post(method, params ?? {}, (error, result) =>
        error ? reject(error) : resolve(result)
      )
    )

  // A named busy loop whose samples tie the profile's clock to hrtime.
  function __offmainRigClockMark(ms) {
    const start = hr()
    const end = start + ms * 1000
    while (hr() < end) {}
    return start
  }
  function __offmainRigInjectedStall() {
    const end = hr() + state.stallMs * 1000
    while (hr() < end) {}
  }

  globalThis.__offmainRig = {
    epochAtHr,
    hr,
    spansOn,
    setFocus(ptyId, tokens) {
      state.focus = { ptyId, tokens: tokens.filter(Boolean) }
      return state.focus
    },
    async startWindow(
      name,
      { profile = true, spans = true, stallMs = 0, stallEveryMs = 2000, loopResolutionMs = 1 } = {}
    ) {
      state.window = name
      state.spans = []
      state.inputs = []
      state.echoes = []
      state.daemonWrites = []
      state.gc = []
      // Its timer wakes main every resolution ms, so quiet windows use a coarse one.
      state.loopDelay = monitorEventLoopDelay({ resolution: loopResolutionMs })
      state.loopDelay.enable()
      // Every main-loop stall of 100 ms or more ([ms into the window, length]), and when a rig window held focus.
      state.gaps = []
      state.focusLog = []
      state.windowStartHrUs = hr()
      let lastTick = hr()
      let focused = null
      state.gapTimer = rawSetInterval(() => {
        const now = hr()
        if (now - lastTick >= 100_000) {
          state.gaps.push([
            Math.round((lastTick - state.windowStartHrUs) / 1000),
            Math.round((now - lastTick) / 1000)
          ])
        }
        lastTick = now
        const isFocused = require('electron').BrowserWindow.getFocusedWindow() !== null
        if (isFocused !== focused) {
          focused = isFocused
          state.focusLog.push([Math.round((now - state.windowStartHrUs) / 1000), isFocused])
        }
      }, 10)
      state.profiling = profile
      if (profile) {
        await post('Profiler.enable')
        await post('Profiler.setSamplingInterval', { interval: 250 })
        await post('Profiler.start')
        await post('HeapProfiler.enable')
        await post('HeapProfiler.startSampling', { samplingInterval: 65536 })
        state.clockMarkHrUs = __offmainRigClockMark(3)
      }
      state.cpuStart = process.cpuUsage()
      state.windowStartHrUs = hr()
      state.recording = true
      state.spanRecording = spansOn && spans
      if (stallMs > 0) {
        state.stallMs = stallMs
        state.stallTimer = setInterval(__offmainRigInjectedStall, stallEveryMs)
      }
      return { startHrUs: state.windowStartHrUs }
    },
    async stopWindow() {
      state.recording = false
      state.spanRecording = false
      if (state.stallTimer) {
        clearInterval(state.stallTimer)
        state.stallTimer = null
      }
      rawClearInterval(state.gapTimer)
      const endHrUs = hr()
      const cpu = process.cpuUsage(state.cpuStart)
      const dir = path.join(outDir, state.window)
      fs.mkdirSync(dir, { recursive: true })
      if (state.profiling) {
        const { profile } = await post('Profiler.stop')
        fs.writeFileSync(path.join(dir, 'main.cpuprofile'), JSON.stringify(profile))
        const { profile: heap } = await post('HeapProfiler.stopSampling')
        fs.writeFileSync(path.join(dir, 'main.heapprofile'), JSON.stringify(heap))
      }
      const delay = state.loopDelay
      const loop = {
        p50Ms: delay.percentile(50) / 1e6,
        p99Ms: delay.percentile(99) / 1e6,
        maxMs: delay.max / 1e6,
        count: delay.count
      }
      delay.disable()
      const record = {
        window: state.window,
        startHrUs: state.windowStartHrUs,
        endHrUs,
        clockMarkHrUs: state.clockMarkHrUs ?? null,
        epochAtHr,
        cpuUserMs: cpu.user / 1000,
        cpuSystemMs: cpu.system / 1000,
        loop,
        spansOn,
        profiled: state.profiling,
        appNapBlocked: state.appNapBlocker !== undefined,
        focus: state.focus,
        gaps: state.gaps,
        focusLog: state.focusLog,
        inputs: state.inputs,
        echoes: state.echoes,
        daemonWrites: state.daemonWrites,
        gc: state.gc,
        spans: state.spans
      }
      fs.writeFileSync(path.join(dir, 'main-window.json'), JSON.stringify(record))
      return {
        dir,
        spans: state.spans.length,
        inputs: state.inputs.length,
        echoes: state.echoes.length,
        daemonWrites: state.daemonWrites.length,
        gc: state.gc.length,
        loop,
        gaps: state.gaps,
        focusLog: state.focusLog,
        cpuMs: (cpu.user + cpu.system) / 1000,
        wallMs: (endHrUs - state.windowStartHrUs) / 1000
      }
    }
  }
  // The startup window opens before any app code runs; the driver closes it once the session is ready.
  if (process.env.ORCA_OFFMAIN_RIG_STARTUP_PROFILE === '1') {
    void globalThis.__offmainRig.startWindow('startup', { loopResolutionMs: 1 })
  }
}
