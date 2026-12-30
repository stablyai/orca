/** Install Electron/Node host facilities before core modules resolve paths, keeping core Electron-free. A singleton supports module-scope/deep reads; existing injected ports stay injected. No node imports: shared enters the web build graph; Node callers install explicit defaults. */

export type AppPathName = 'userData' | 'home' | 'appData' | 'temp' | 'downloads' | 'logs' | 'exe'

export type AppEnvironment = {
  /** Mirrors electron `app.getPath`. `userData` is the load-bearing one. */
  getPath(name: AppPathName): string
  /** Mirrors electron `app.getAppPath()` — the install/bundle root. */
  getAppPath(): string
  getVersion(): string
  isPackaged(): boolean
  /** A headless host's profile-scoped CLI, when it has no Electron resources directory. */
  getCliLauncherPath?(): string | null
  /** Shutdown hook: electron `will-quit`, or SIGTERM/SIGINT on a Node host. */
  onWillQuit(handler: () => void): void
  exit(code?: number): void
  /** Return no Chromium metrics on Node. Keep this on the port because its sole consumer, memory/collector.ts, reads at module scope. */
  getAppMetrics(): AppProcessMetric[]
  /** OS PIDs of Chromium renderers hosting embedded browser pages, so memory/collector.ts stays Electron-free. */
  getBrowserRendererPids?(): ReadonlySet<number>
  /** Mirrors electron `app.getPreferredSystemLanguages()` when the host provides OS locales. */
  getPreferredSystemLanguages?(): readonly string[]
  /** Mirrors electron `app.isReady()` so pre-ready startup dialogs avoid caching an early locale read. */
  isAppReady?(): boolean
}

/** Loose structural mirror of electron's ProcessMetric, so shared code stays Electron-free. */
export type AppProcessMetric = {
  pid: number
  type?: string
  cpu?: { percentCPUUsage?: number }
  memory?: { workingSetSize?: number; privateBytes?: number }
  [key: string]: unknown
}

declare const __ORCA_BUN_AOT__: boolean | undefined

/** Anchor to the realm via a global symbol so vi.resetModules and older release checkouts share one slot; under Bun AOT use module state so globalThis stays untainted for --trim and global devirtualization. */
const SLOT = Symbol.for('orca.host.appEnvironment')

type Slot = {
  [SLOT]?: AppEnvironment | null
}

let aotAppEnvironment: AppEnvironment | null = null

function read(): AppEnvironment | null {
  if (typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) {
    return aotAppEnvironment
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Anchors AppEnvironment on globalThis via Symbol.for across Node bundles and test module resets.
  return (globalThis as unknown as Slot)[SLOT] ?? null
}

/** Install the active environment. Each entrypoint calls this once, before any consumer resolves a path. */
export function setAppEnvironment(environment: AppEnvironment): void {
  if (typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) {
    aotAppEnvironment = environment
    return
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Anchors AppEnvironment on globalThis via Symbol.for across Node bundles and test module resets.
  ;(globalThis as unknown as Slot)[SLOT] = environment
}

/** Let desktop/Node-fork callers check availability when no app root is legitimate and should mean null. */
export function hasAppEnvironment(): boolean {
  return read() !== null
}

export function getAppEnvironment(): AppEnvironment {
  const current = read()
  if (!current) {
    // Fail at the first missing install instead of silently writing user state to the wrong userData directory.
    throw new Error(
      'AppEnvironment not initialized — call setAppEnvironment() during startup before resolving app paths'
    )
  }
  return current
}
