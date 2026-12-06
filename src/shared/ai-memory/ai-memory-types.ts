export type AiMemoryGlobalSettings = {
  /** Only toggles the sidebar shortcut; AI Memory stays reachable from Settings. */
  showAiMemoryButton?: boolean
}

export type AiMemoryProviderId = 'akita-ai-memory' | (string & {})

export type AiMemoryProviderCapabilities = {
  supportsProjects: boolean
  supportsPages: boolean
  supportsSearch: boolean
  supportsCreateEdit: boolean
  supportsDeleteRestore: boolean
  supportsImport: boolean
  supportsExport: boolean
  supportsProjectLink: boolean
  supportsWebUi: boolean
  supportsMaintenance: boolean
}

export type AiMemoryProviderDescriptor = {
  id: AiMemoryProviderId
  name: string
  description: string
  homepageUrl?: string
  capabilities: AiMemoryProviderCapabilities
}

export type AiMemoryProviderConfig = {
  serverUrl: string
  dataDir: string
  binaryPath: string
  authToken?: string
  defaultWorkspace: string
}

export type AiMemoryProjectLinkSource = 'manual' | 'marker' | 'auto'

export type AiMemoryProjectLink = {
  repoId: string
  repoPath: string
  repoName: string
  providerId: AiMemoryProviderId
  workspace: string
  project: string
  markerPath?: string
  source?: AiMemoryProjectLinkSource
  linkedAt: string
}

export type AiMemoryGlobalConfig = {
  activeProviderId: AiMemoryProviderId
  providers: Record<string, AiMemoryProviderConfig>
  projectLinks: Record<string, AiMemoryProjectLink>
}

export type AiMemoryStatus = {
  providerId: AiMemoryProviderId
  providerName: string
  installed: boolean
  running: boolean
  version?: string
  serverUrl?: string
  webUiUrl?: string
  dataDir?: string
  binaryPath?: string
  projectCount?: number
  pageCount?: number
  error?: string
}

export type AiMemoryRemoteProject = {
  workspace: string
  project: string
  identity?: string
  repoPath?: string
  pageCount?: number
  updatedAt?: string
  accessMode?: string
}

export type AiMemoryLinkedRepoView = {
  repoId: string
  repoName: string
  repoPath: string
  isFolderWorkspace: boolean
  projectGroupId?: string | null
  projectGroupName?: string | null
  link: AiMemoryProjectLink | null
  detectedMarker: { workspace: string; project: string; markerPath: string } | null
}

export type AiMemoryPageSummary = {
  path: string
  title: string
  kind: string
  tier?: string
  pinned?: boolean
  updatedAt?: string
  abstract?: string
  tags?: string[]
  sizeBytes?: number
}

export type AiMemoryPageDetail = {
  path: string
  title: string
  kind: string
  content: string
  rawMarkdown: string
  updatedAt?: string
  pinned?: boolean
  relatedPaths?: string[]
}

export type AiMemorySearchResult = {
  path: string
  title: string
  kind: string
  snippet: string
  score: number
  workspace: string
  project: string
}

export type AiMemoryWritePageInput = {
  workspace: string
  project: string
  path: string
  title: string
  kind?: string
  content: string
  pinned?: boolean
}

export type AiMemoryExportFormat = 'okf-archive' | 'backup-archive' | 'markdown-folder'

export type AiMemoryExportRequest = {
  workspace: string
  project: string
  format: AiMemoryExportFormat
  destinationPath: string
}

export type AiMemoryExportResult = {
  ok: boolean
  outputPath: string
  exportedCount?: number
  message: string
}

export type AiMemoryImportFormat =
  | 'okf-archive'
  | 'backup-archive'
  | 'claude-memory'
  | 'omc-wiki'
  | 'markdown-folder'

export type AiMemoryImportRequest = {
  workspace: string
  project: string
  format: AiMemoryImportFormat
  sourcePath: string
  dryRun?: boolean
  pinned?: boolean
}

export type AiMemoryImportResult = {
  ok: boolean
  importedCount?: number
  message: string
  output?: string
}

export type AiMemoryMaintenanceAction =
  | 'lint'
  | 'consolidate'
  | 'auto-improve'
  | 'forget-sweep'
  | 'reindex'
  | 'bootstrap'

export type AiMemoryMaintenanceResult = {
  ok: boolean
  action: AiMemoryMaintenanceAction
  message: string
  output?: string
}

export type AiMemorySetupAction = 'install' | 'setup' | 'install-and-setup'

export type AiMemorySetupResult = {
  ok: boolean
  action: AiMemorySetupAction
  message: string
  output?: string
  snapshot: AiMemoryBootstrapSnapshot
}

export type AiMemoryBootstrapSnapshot = {
  config: AiMemoryGlobalConfig
  providers: AiMemoryProviderDescriptor[]
  status: AiMemoryStatus
  projects: AiMemoryRemoteProject[]
  linkedRepos: AiMemoryLinkedRepoView[]
}
