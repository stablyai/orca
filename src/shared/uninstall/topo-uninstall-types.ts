/** How this copy of Topo was installed; decides the last step the user takes to delete the app. */
export type TopoUninstallInstallKind =
  | 'mac-app'
  | 'mac-homebrew'
  | 'windows-installer'
  | 'linux-appimage'
  | 'linux-package'
  | 'unknown'

/** One part of the cleanup, run in this order. */
export type TopoUninstallStep =
  | 'agent-hooks'
  | 'cli-command'
  | 'background-service'
  | 'hook-scripts'
  | 'ssh-hosts'
  | 'terminal-daemon'

export const TOPO_UNINSTALL_STEPS: readonly TopoUninstallStep[] = [
  'agent-hooks',
  'cli-command',
  'background-service',
  'hook-scripts',
  'ssh-hosts',
  // Last, so no other step depends on it; it ends the user's open terminals.
  'terminal-daemon'
]

/**
 * `kept-shared`: another Topo build still uses it, so it stays.
 * `needs-user`: Topo can't do it from here (an offline SSH host); the entry names what to run.
 */
export type TopoUninstallEntryState = 'present' | 'removed' | 'kept-shared' | 'needs-user' | 'error'

/** A file Topo changes; `topoData` is set when it sits in Topo's own data folder. */
export type TopoUninstallPath = {
  /** The full path, with the home folder shown as `~`. */
  path: string
  /** `relative` is the part after the account home or the data folder. */
  topoData: { kind: 'codex-account' | 'app-data'; relative: string } | null
}

export type TopoUninstallAgentEntry = {
  agent: string
  /** Every file Topo changes or deletes for this agent. */
  paths: TopoUninstallPath[]
  state: TopoUninstallEntryState
  /** One short line, e.g. "Permission denied". */
  detail: string | null
}

export type TopoUninstallHostEntry = {
  hostId: string
  label: string
  connected: boolean
  state: TopoUninstallEntryState
  detail: string | null
}

export type TopoUninstallSimpleEntry = {
  /** What the row shows on the right: a path, a command name, or a service label. */
  location: string
  state: TopoUninstallEntryState
  detail: string | null
  /** Internal, not rendered: the directory the background service units were found in when planned. */
  unitDirectory?: string
}

/** What would change, and after a step runs, what did. Steps with nothing to do are null or empty. */
export type TopoUninstallPlan = {
  /** Main retains the approved daemon identities for this preview. */
  readonly planId?: string
  installKind: TopoUninstallInstallKind
  agents: TopoUninstallAgentEntry[]
  cliCommand: (TopoUninstallSimpleEntry & { commandName: string }) | null
  backgroundService: TopoUninstallSimpleEntry | null
  hookScripts: TopoUninstallSimpleEntry | null
  hosts: TopoUninstallHostEntry[]
  /** This machine's terminal daemon, present only while one is running; stopping it ends open terminals. */
  terminalDaemon: TopoUninstallSimpleEntry | null
  /** Set when another Topo build (stable, RC or dev) still uses the shared hooks. */
  otherTopoBuildName: string | null
  /** The app bundle, AppImage or install folder to reveal, when there is one. */
  appPath: string | null
  /** The command that deletes the app when the OS needs one (Homebrew, apt, dnf). */
  removeAppCommand: string | null
}

export type TopoUninstallCommitPlanResult =
  | { status: 'committed'; plan: TopoUninstallPlan }
  | { status: 'reconfirm'; plan: TopoUninstallPlan }

export type TopoUninstallRunStepArgs = {
  step: TopoUninstallStep
  /** Retry only these agents or hosts. */
  only?: string[]
}

export type TopoUninstallFinishAction = 'quit' | 'reveal-app' | 'open-windows-uninstaller'
