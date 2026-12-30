// Older hosts lack terminalCensus; absent capability means unverifiable, never zero terminals.
export const ORCAD_TERMINAL_CENSUS_RUNTIME_CAPABILITY = 'orcad.terminal-census.v1' as const
export const ORCAD_MANAGED_STOP_FENCE_RUNTIME_CAPABILITY = 'orcad.managed-stop-fence.v1' as const

// Absent capability refuses migration operations instead of calling missing methods on older hosts.
export const ORCAD_MIGRATION_CATALOG_RUNTIME_CAPABILITY = 'orcad.migration-catalog.v1' as const

// Abort by reference releases fences whose manifest cannot fit a request (before #30836). Older hosts lack this method.
export const ORCAD_MIGRATION_CATALOG_ABORT_BY_REFERENCE_RUNTIME_CAPABILITY =
  'orcad.migration-catalog-abort-by-reference.v1' as const

// Advertised by WSL hosts that take a workspace's tabs after its move. A desktop keeps them until then.
export const ORCAD_MIGRATION_STAYED_TABS_RUNTIME_CAPABILITY =
  'orcad.migration-stayed-tabs.v1' as const

// Gate each non-SSH source kind: older destinations strip source.kind and could misread WSL as SSH.
// Advertise local-wsl only once the destination parses that discriminator.
export const ORCAD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY =
  'orcad.migration-source.local-wsl.v1' as const

// The blob channel also requires each installed kind’s orcad.migration-blob.<kind>.v1 capability.
export const ORCAD_MIGRATION_BLOB_CHANNEL_RUNTIME_CAPABILITY = 'orcad.migration-blob.v1' as const

// Push desktop-owned host accounts (WSL) only to hosts supporting accounts.setHostLaunchEnv.
export const HOST_ACCOUNT_LAUNCH_ENV_RUNTIME_CAPABILITY = 'accounts.host-launch-env.v1' as const

// settings.update accepts nativeChatAutoName, so a WSL host's chat naming follows the desktop switch.
export const HOST_CHAT_AUTO_NAME_SETTING_RUNTIME_CAPABILITY =
  'settings.native-chat-auto-name.v1' as const

// settings.update accepts antigravityChatNaming, so a WSL host's Antigravity naming follows the desktop switch.
export const HOST_ANTIGRAVITY_CHAT_NAMING_SETTING_RUNTIME_CAPABILITY =
  'settings.antigravity-chat-naming.v1' as const

// settings.update accepts chatNaming (conversationName recipe/model/custom command), so remote & WSL hosts configure chat naming (#72122).
export const HOST_CHAT_NAMING_RECIPE_SETTING_RUNTIME_CAPABILITY = 'settings.chat-naming.v1' as const

// Older orcads reject --reclaim-stale-lock; without this capability offer manual instructions.
export const ORCAD_STALE_LOCK_RECLAIM_RUNTIME_CAPABILITY = 'orcad.stale-lock-reclaim.v1' as const

// A WSL host's Remove asks host.peerDesktops before ending a server other desktops may share.
export const ORCAD_PEER_DESKTOPS_RUNTIME_CAPABILITY = 'orcad.peer-desktops.v1' as const

// A socket whose handshake carries the passive client capability only watches: idle exit ignores it.
// Advertised so a client can tell whether its passive socket will be ignored; sending it is always safe.
export const ORCAD_IDLE_PASSIVE_CLIENTS_RUNTIME_CAPABILITY =
  'orcad.idle-passive-clients.v1' as const
export const IDLE_PASSIVE_CLIENT_CAPABILITY = 'client.idle-passive.v1' as const

// A desktop control socket that may stay open while its host idles: the socket alone doesn't hold
// idle exit, but its ordinary requests still count as use (probes, declarations, streams don't).
// Not the passive capability: older orcads would ignore every request on it.
export const ORCAD_IDLE_PASSIVE_CONTROL_RUNTIME_CAPABILITY =
  'orcad.idle-passive-control.v1' as const
export const IDLE_PASSIVE_CONTROL_CLIENT_CAPABILITY = 'client.idle-passive-control.v1' as const
// Streams that mean a person is looking at the host's page or dev server: they hold idle exit for
// as long as they stay open, on a passive control socket too (a relayed link is always one).
export const IDLE_HOLDING_BROWSER_STREAMS: ReadonlySet<string> = new Set([
  'browser.screencast',
  'network.browserTunnel'
])

// repo.add honours allowWindowsDrive for a folder project. Older hosts drop the field and refuse,
// so a client offers the agents-only Windows-drive folder only to a host advertising this.
export const WSL_HOST_WINDOWS_DRIVE_FOLDER_RUNTIME_CAPABILITY =
  'repo.add.windows-drive-folder.v1' as const

// Advertised by servers that handle authenticated `rpc.cancel` frames on the shared control socket.
export const ORCAD_RPC_CANCEL_RUNTIME_CAPABILITY = 'rpc.cancel.v1' as const

// Unary reads allowed to send `rpc.cancel` on leave or timeout over the shared control socket.
export const SHARED_CONTROL_CANCELLABLE_UNARY_METHODS: ReadonlySet<string> = new Set([
  'bots.items.owner.show',
  'bots.items.owner.list'
])

export const ORCAD_RUNTIME_CAPABILITIES = [
  WSL_HOST_WINDOWS_DRIVE_FOLDER_RUNTIME_CAPABILITY,
  ORCAD_STALE_LOCK_RECLAIM_RUNTIME_CAPABILITY,
  ORCAD_TERMINAL_CENSUS_RUNTIME_CAPABILITY,
  ORCAD_MANAGED_STOP_FENCE_RUNTIME_CAPABILITY,
  ORCAD_MIGRATION_CATALOG_RUNTIME_CAPABILITY,
  ORCAD_MIGRATION_CATALOG_ABORT_BY_REFERENCE_RUNTIME_CAPABILITY,
  HOST_ACCOUNT_LAUNCH_ENV_RUNTIME_CAPABILITY,
  HOST_CHAT_AUTO_NAME_SETTING_RUNTIME_CAPABILITY,
  HOST_ANTIGRAVITY_CHAT_NAMING_SETTING_RUNTIME_CAPABILITY,
  HOST_CHAT_NAMING_RECIPE_SETTING_RUNTIME_CAPABILITY,
  ORCAD_PEER_DESKTOPS_RUNTIME_CAPABILITY,
  ORCAD_IDLE_PASSIVE_CLIENTS_RUNTIME_CAPABILITY,
  ORCAD_IDLE_PASSIVE_CONTROL_RUNTIME_CAPABILITY,
  ORCAD_RPC_CANCEL_RUNTIME_CAPABILITY
] as const
