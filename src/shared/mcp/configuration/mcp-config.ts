import { parseJsonWithoutByteOrderMark } from '../../text/byte-order-mark'
import {
  isMcpConfigInspectionNameWithinLimit,
  isMcpConfigInspectionTextWithinLimit,
  MCP_CONFIG_INSPECTION_MAX_SERVERS
} from './mcp-config-inspection-limits'
import { summarizeMcpServer } from './mcp-server-inspection'

export type McpConfigFormat = 'workspace' | 'cursor' | 'claude'

export type McpConfigCandidate = {
  format: McpConfigFormat
  label: string
  relativePath: string
  serversPath: string[]
}

export type McpConfigDirectoryEntry = {
  name: string
  isDirectory: boolean
}

export type McpServerTransport = 'stdio' | 'http' | 'unknown'
export type McpServerStatus = 'enabled' | 'disabled' | 'invalid'

export type McpServerIssueCode =
  | 'entry-not-object'
  | 'command-too-long'
  | 'url-too-long'
  | 'env-too-large'
  | 'missing-command-or-url'
  | 'missing-url'
  | 'missing-command'

export type McpConfigInspectionErrorCode =
  | 'config-too-large'
  | 'invalid-json'
  | 'collection-too-large'

export type McpServerSummary = {
  name: string
  transport: McpServerTransport
  status: McpServerStatus
  command?: string
  url?: string
  env?: Record<string, string>
  issue?: string
  issueCode?: McpServerIssueCode
}

export type McpConfigInspection = {
  candidate: McpConfigCandidate
  exists: boolean
  status: 'missing' | 'valid' | 'invalid'
  servers: McpServerSummary[]
  error?: string
  errorCode?: McpConfigInspectionErrorCode
  errorDetail?: string
}

export const MCP_CONFIG_CANDIDATES: McpConfigCandidate[] = [
  {
    format: 'workspace',
    label: 'Workspace',
    relativePath: '.mcp.json',
    serversPath: ['mcpServers']
  },
  {
    format: 'cursor',
    label: 'Cursor',
    relativePath: '.cursor/mcp.json',
    serversPath: ['mcpServers']
  },
  {
    format: 'claude',
    label: 'Claude',
    relativePath: '.claude.json',
    serversPath: ['mcpServers']
  },
  {
    format: 'claude',
    label: 'Claude workspace',
    relativePath: '.claude/mcp.json',
    serversPath: ['mcpServers']
  }
]

export const MCP_STARTER_CONFIG = `{
  "mcpServers": {}
}
`

export function getMcpConfigParentDirs(
  candidates: readonly McpConfigCandidate[] = MCP_CONFIG_CANDIDATES
): string[] {
  return Array.from(
    new Set(
      candidates
        .map((candidate) => getRelativeParentDir(candidate.relativePath))
        .filter((parentDir) => parentDir !== '')
    )
  )
}

export function getMcpConfigCandidateParentDir(candidate: McpConfigCandidate): string {
  return getRelativeParentDir(candidate.relativePath)
}

export function selectExistingMcpConfigCandidates(
  entriesByRelativeDir: ReadonlyMap<string, readonly McpConfigDirectoryEntry[]>,
  candidates: readonly McpConfigCandidate[] = MCP_CONFIG_CANDIDATES
): McpConfigCandidate[] {
  return candidates.filter((candidate) => {
    const parentDir = getRelativeParentDir(candidate.relativePath)
    const basename = getRelativeBasename(candidate.relativePath)
    const entries = entriesByRelativeDir.get(parentDir) ?? []
    return entries.some((entry) => entry.name === basename && !entry.isDirectory)
  })
}

export function canInspectLocalMcpConfigRoot(rootPath: string, isWindowsHost: boolean): boolean {
  if (isWindowsHost) {
    return true
  }
  return !/^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/.test(rootPath)
}

export function inspectMcpConfigContent(
  candidate: McpConfigCandidate,
  content: string | null
): McpConfigInspection {
  if (content === null) {
    return { candidate, exists: false, status: 'missing', servers: [] }
  }
  if (!isMcpConfigInspectionTextWithinLimit(content)) {
    return {
      candidate,
      exists: true,
      status: 'invalid',
      servers: [],
      error: 'MCP config exceeds the inspection size limit.',
      errorCode: 'config-too-large'
    }
  }

  let parsed: unknown
  try {
    parsed = parseJsonWithoutByteOrderMark(content)
  } catch (error) {
    const detail = error instanceof Error ? error.message.trim() : ''
    return {
      candidate,
      exists: true,
      status: 'invalid',
      servers: [],
      error: detail || 'Invalid JSON',
      errorCode: 'invalid-json',
      ...(detail ? { errorDetail: detail } : {})
    }
  }

  const rawServers = extractObjectAtPath(parsed, candidate.serversPath)
  if (!rawServers) {
    return { candidate, exists: true, status: 'valid', servers: [] }
  }
  const serverEntries = collectMcpServerEntries(rawServers)
  if (!serverEntries) {
    return {
      candidate,
      exists: true,
      status: 'invalid',
      servers: [],
      error: 'MCP server collection exceeds the inspection limits.',
      errorCode: 'collection-too-large'
    }
  }

  return {
    candidate,
    exists: true,
    status: 'valid',
    servers: serverEntries.map(([name, entry]) => summarizeMcpServer(name, entry))
  }
}

type Translate = (key: string, fallback: string) => string

export function formatMcpConfigError(
  config: Pick<McpConfigInspection, 'error' | 'errorCode' | 'errorDetail'>,
  t: Translate
): string | undefined {
  switch (config.errorCode) {
    case 'config-too-large':
      return t(
        'settings.mcp.errors.configTooLarge',
        'MCP config exceeds the inspection size limit.'
      )
    case 'invalid-json':
      return config.errorDetail || t('settings.mcp.invalidJson', 'Invalid JSON')
    case 'collection-too-large':
      return t(
        'settings.mcp.errors.collectionTooLarge',
        'MCP server collection exceeds the inspection limits.'
      )
    case undefined:
      break
  }
  // No code, or one from a newer host: keep the English.
  return config.error
}

function collectMcpServerEntries(rawServers: Record<string, unknown>): [string, unknown][] | null {
  const entries: [string, unknown][] = []
  for (const name in rawServers) {
    if (!Object.hasOwn(rawServers, name)) {
      continue
    }
    if (
      entries.length >= MCP_CONFIG_INSPECTION_MAX_SERVERS ||
      !isMcpConfigInspectionNameWithinLimit(name)
    ) {
      return null
    }
    entries.push([name, rawServers[name]])
  }
  return entries
}

function getRelativeParentDir(relativePath: string): string {
  const normalizedPath = relativePath.replace(/\\/g, '/')
  const separatorIndex = normalizedPath.lastIndexOf('/')
  return separatorIndex === -1 ? '' : normalizedPath.slice(0, separatorIndex)
}

function getRelativeBasename(relativePath: string): string {
  const normalizedPath = relativePath.replace(/\\/g, '/')
  const separatorIndex = normalizedPath.lastIndexOf('/')
  return separatorIndex === -1 ? normalizedPath : normalizedPath.slice(separatorIndex + 1)
}

function extractObjectAtPath(
  value: unknown,
  pathSegments: string[]
): Record<string, unknown> | null {
  let current = value
  for (const segment of pathSegments) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) {
      return null
    }
    current = (current as Record<string, unknown>)[segment]
  }
  return current && typeof current === 'object' && !Array.isArray(current)
    ? (current as Record<string, unknown>)
    : null
}
