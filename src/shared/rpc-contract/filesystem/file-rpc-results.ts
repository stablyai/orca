import type { EditorFormatResult } from '../../editor/formatting/editor-formatter'
import type { FilesystemPathFlavor } from '../../file-access/filesystem-path-flavor'
import type { RuntimeFileOpenResult } from '../../file-access/runtime-editor-file-open'
import type { PathStat } from '../../file-access/path-stat'
import type {
  RuntimeFilePreviewResult,
  RuntimeFileReadChunkResult,
  RuntimeFileReadResult
} from '../../file-content/runtime-file-read'
import type { DirEntry } from '../../file-listing/directory-entry'
import type { DirEntryPage } from '../../file-listing/file-dir-page'
import type { MarkdownDocument } from '../../file-listing/file-document'
import type { RuntimeFileListResult } from '../../file-listing/runtime-file-list'
import type { RuntimeMediaStreamGrant } from '../../file-preview/runtime-media-stream'
import type { SearchResult } from '../../file-search/code-search-types'
import type { RuntimeTerminalPathResolution } from '../../terminal/runtime-terminal-file-path'

export type RuntimeServerDirectoryListing = {
  resolvedPath: string
  entries: (DirEntry & { isGitRepo?: true })[]
  pathFlavor: FilesystemPathFlavor
  isGitRepo?: boolean
}

export type FileRpcResults = {
  'files.browseServerDir': RuntimeServerDirectoryListing
  'files.formatText': EditorFormatResult
  'files.listAll': string[]
  'files.listMarkdownDocuments': MarkdownDocument[]
  'files.open': RuntimeFileOpenResult
  'files.openDiff': RuntimeFileOpenResult
  'files.openMediaStream': RuntimeMediaStreamGrant
  'files.read': RuntimeFileReadResult
  'files.readChunk': RuntimeFileReadChunkResult
  'files.readDir': DirEntry[] | DirEntryPage
  'files.readPreview': RuntimeFilePreviewResult
  'files.readTerminalArtifact': RuntimeFileReadResult
  'files.readTerminalArtifactChunk': RuntimeFileReadChunkResult
  'files.readTerminalArtifactPreview': RuntimeFilePreviewResult
  'files.resolveTerminalPath': RuntimeTerminalPathResolution
  'files.saveBegin': { saveId: string }
  'files.search': SearchResult
  'files.searchPaths': RuntimeFileListResult
  'files.stat': PathStat & { ctime?: number }
  'files.statTerminalArtifact': PathStat & { ctime?: number }
}
