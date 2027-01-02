import type { ProjectSecretDeclaration } from '../project/project-config-types'

export type SetupRunPolicy = 'ask' | 'run-by-default' | 'skip-by-default'
export const SETUP_AGENT_STARTUP_POLICIES = ['start-immediately', 'wait-for-setup'] as const
export type SetupAgentStartupPolicy = (typeof SETUP_AGENT_STARTUP_POLICIES)[number]
export type HookCommandSourcePolicy = 'shared-only' | 'local-only' | 'run-both'

export type OrcaProjectCommand = {
  name: string
  command: string
  description?: string
  port?: number
  icon?: string
}

export type OrcaHooks = {
  scripts: {
    setup?: string // Runs after worktree is created
    initialize?: string // Runs on fresh checkout / cloud snapshot build
    refresh?: string // Runs when a cached checkout moves to a newer commit
    archive?: string // Runs before worktree is archived
  }
  setupAgentStartupPolicy?: SetupAgentStartupPolicy
  issueCommand?: string // Shared default command for linked GitHub issues
  defaultTabs?: OrcaDefaultTabTemplate[] // Terminal tabs to create once for a new worktree
  commands?: OrcaProjectCommand[] // Named on-demand project commands (test, lint, dev, etc.)
  secrets?: ProjectSecretDeclaration[] // Portable secret names only (never values or vault refs)
  environmentRecipes?: OrcaVmRecipe[] // Project-scoped per-workspace environment recipes
  environmentRecipeDiagnostics?: OrcaVmRecipeDiagnostic[] // Non-fatal validation issues from environmentRecipes
  worktree?: OrcaWorktreeDefaults // Project-scoped defaults applied when a worktree is created
}

export type OrcaWorktreeDefaults = {
  // Share large rebuildable directories such as node_modules across worktrees instead of copying installs.
  sharedDirectories?: string[]
  // Copy untracked files matching these relative paths/patterns (e.g. .env.local) into new worktrees.
  include?: string[]
}

export type OrcaDefaultTabTemplate = {
  title?: string
  color?: string
  command?: string
}

export type EphemeralVmCheckoutMode = 'orca-worktree' | 'provisioned-root'

export type OrcaVmRecipe = {
  id: string
  name: string
  create: string
  checkoutMode?: EphemeralVmCheckoutMode
  description?: string
  suspend?: string
  resume?: string
  destroy?: string
  destroyDisabled?: boolean
  // Per-mode wall-clock limits; orca.yaml accepts one number for every mode or a per-mode map.
  timeoutSeconds?: OrcaVmRecipeTimeoutSeconds
  // Opt-in allowlist of Orca's environment variables the scripts receive (plus a safe base set).
  // Omitted means scripts inherit the full environment.
  passEnv?: string[]
}

export type OrcaVmRecipeLifecycleMode = 'create' | 'suspend' | 'resume' | 'destroy'

export type OrcaVmRecipeTimeoutSeconds = Partial<Record<OrcaVmRecipeLifecycleMode, number>>

export type OrcaVmRecipeDiagnostic = {
  index: number
  recipeId?: string
  field?: string
  message: string
}

export type RepoHookSettings = {
  // Retain the old hook-UI mode so persisted state reads without migration.
  mode: 'auto' | 'override'
  setupRunPolicy?: SetupRunPolicy
  setupAgentStartupPolicy?: SetupAgentStartupPolicy
  commandSourcePolicy?: HookCommandSourcePolicy
  scripts: {
    setup: string
    devcontainerCommands?: string[]
    archive: string
  }
}

/** A setup found in the repo's files, to save as its own; `archive` only when one was found. */
export type ImportedSetup = {
  setup: string
  archive?: string
  devcontainerCommands?: string[]
  hasSharedHooks: boolean
}

/** The hook settings to change; the host keeps every other one as saved. */
export type HookSettingsChange = Partial<
  Pick<RepoHookSettings, 'setupRunPolicy' | 'setupAgentStartupPolicy' | 'commandSourcePolicy'>
> & { setupScript?: string; archiveScript?: string; importedSetup?: ImportedSetup }

/** The slice of a client's local hook settings shipped with one create; scripts and policies only, never paths or ids. */
export type ShippedRepoHookSettings = {
  scripts?: {
    setup?: string
    /** The steps `setup` was joined from, so an early exit in one doesn't skip the rest. */
    devcontainerCommands?: string[]
    archive?: string
  }
  setupRunPolicy?: SetupRunPolicy
  commandSourcePolicy?: HookCommandSourcePolicy
}

export type PersistedTrustedOrcaHookEntry = {
  contentHash: string
  approvedAt: number
  /** Earlier approvals, newest first, so switching between branches' scripts doesn't re-prompt. */
  previousContentHashes?: string[]
}

export type PersistedTrustedOrcaHookRepo = {
  all?: {
    approvedAt: number
  }
  setup?: PersistedTrustedOrcaHookEntry
  initialize?: PersistedTrustedOrcaHookEntry
  refresh?: PersistedTrustedOrcaHookEntry
  commands?: PersistedTrustedOrcaHookEntry
  archive?: PersistedTrustedOrcaHookEntry
  issueCommand?: PersistedTrustedOrcaHookEntry
  vmRecipe?: PersistedTrustedOrcaHookEntry
}

export type PersistedTrustedOrcaHooks = Record<string, PersistedTrustedOrcaHookRepo>
