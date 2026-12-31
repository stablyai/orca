export type SearchMatch = {
  line: number
  column: number
  matchLength: number
  lineContent: string
  displayColumn?: number
  displayMatchLength?: number
}

export type SearchFileResult = {
  filePath: string
  relativePath: string
  matches: SearchMatch[]
  matchCount?: number
}

export type SearchResult = {
  files: SearchFileResult[]
  totalMatches: number
  truncated: boolean
}

type SearchLane = 'sidebar' | 'navigation' | 'quick-open'

export type SearchOptions = {
  query: string
  rootPath: string
  caseSensitive?: boolean
  wholeWord?: boolean
  useRegex?: boolean
  includePattern?: string
  excludePattern?: string
  maxResults?: number
  /** Git-ignored files match a file pattern (`*.ts`) only when nothing else does; navigation wants generated files, so it leaves this off. */
  includeSkipsIgnored?: boolean
  /** File patterns match names in any case. Older hosts ignore it. */
  globsIgnoreCase?: boolean
  /** Isolates concurrent callers so editor navigation does not cancel sidebar text searches. */
  searchLane?: SearchLane
}
