// Project editor/diff/preview records and transient views into compatible session.tabs rows; sourceFileId matches the window’s open-file ID.

import type {
  RuntimeMobileSessionFileTab,
  RuntimeMobileSessionMarkdownTab
} from '../../remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { ReportedEditorFile } from '../workspace-layout-reported-view'
import type { LayoutEditorView } from '../editor-tabs/layout-editor-view'
import { editorRowHost } from '../../workspace-session/session-tab-file-host'
import { editorTabFileName } from '../editor-tabs/editor-tab-file-name'
import { isCombinedDiffSource } from '../published-layout/session-tabs-rowless-tabs'
import type { DesktopLayoutView } from '../persistence/workspace-layout-beside'
import { editorFileKey, editorTabFile } from '../editor-tabs/workspace-layout-editor-tab-file'
import type { LayoutContentTab, LayoutEditorFile, WorkspaceLayout } from '../workspace-layout-model'
import { formatHostFilePath } from '../../file-access/clipboard-file-path'

export type EditorRowScope = {
  key: string
  workspace: WorkspaceLayout
  view: Pick<DesktopLayoutView, 'editorDrafts'>
  activeTabId: string | null
  /** A client's report of its open files (by entity id); when given, its dirty set is the one shown. */
  reportedEditorFiles?: Readonly<Record<string, ReportedEditorFile>>
  filePathPlatform?: string
  filePathWebClient?: boolean
}

type EditorRow = RuntimeMobileSessionMarkdownTab | RuntimeMobileSessionFileTab

function editorReference(
  file: LayoutEditorFile,
  tab: LayoutContentTab,
  scope: EditorRowScope,
  isUntitled = scope.reportedEditorFiles?.[tab.entityId]?.isUntitled === true
) {
  if (isUntitled) {
    return undefined
  }
  return {
    unifiedTabId: tab.id,
    kind: 'editor' as const,
    filePath: formatHostFilePath(file.filePath, {
      platform: scope.filePathPlatform ?? process.platform,
      webClient: scope.filePathWebClient ?? false,
      localOpenable: !file.runtimeEnvironmentId && !file.externalSshTargetId
    })
  }
}

const tabRowProps = (
  tab: LayoutContentTab,
  scope: EditorRowScope,
  file: LayoutEditorFile,
  isUntitled = untitledOf(scope, file, tab.entityId).isUntitled === true
) => {
  const tabReference = editorReference(file, tab, scope, isUntitled)
  return {
    color: tab.color ?? null,
    isPinned: tab.isPinned === true,
    isActive: scope.activeTabId === tab.id,
    ...(tabReference ? { tabReference } : {})
  }
}

function hasDraft(
  scope: EditorRowScope,
  file: Pick<LayoutEditorFile, 'filePath' | 'runtimeEnvironmentId'>,
  entityId: string
): boolean {
  if (scope.reportedEditorFiles) {
    return scope.reportedEditorFiles[entityId]?.isDirty === true
  }
  return scope.view.editorDrafts[scope.key]?.[editorFileKey(file)]?.dirtyDraftContent !== undefined
}

/** The reported draft's version, so a phone sees an unsaved edit change; else the file's own. */
function documentVersionOf(scope: EditorRowScope, entityId: string): string {
  return scope.reportedEditorFiles?.[entityId]?.draftVersion ?? `file:${entityId}`
}

function untitledOf(
  scope: EditorRowScope,
  file: Pick<LayoutEditorFile, 'isUntitled'> | undefined,
  entityId: string
): { isUntitled?: true } {
  if (scope.reportedEditorFiles) {
    return scope.reportedEditorFiles[entityId]?.isUntitled ? { isUntitled: true } : {}
  }
  return file?.isUntitled === true ? { isUntitled: true } : {}
}

/** An editor tab's row: a markdown preview from its view, else the file record it shows. */
export function editorTabRow(tab: LayoutContentTab, scope: EditorRowScope): EditorRow | null {
  const editorView = scope.workspace.editorViews?.[tab.id]
  if (editorView?.view.mode === 'markdown-preview') {
    return markdownPreviewRow(
      tab,
      editorView.file,
      editorView.view.markdownPreviewSourceFileId,
      scope
    )
  }
  const file = editorTabFile(scope.workspace, tab.entityId)
  if (!file) {
    return null
  }
  const common = {
    id: tab.id,
    filePath: file.filePath,
    relativePath: file.relativePath,
    isDirty: hasDraft(scope, file, tab.entityId),
    ...tabRowProps(tab, scope, file),
    ...editorRowHost(file)
  }
  if (file.language === 'markdown') {
    return {
      ...common,
      type: 'markdown',
      title: editorTabFileName(file.relativePath, file.filePath) || 'Markdown',
      language: 'markdown',
      mode: 'edit',
      // The window's open-file id (a path or an owned id), which the tab's entity id is.
      sourceFileId: tab.entityId,
      sourceFilePath: file.filePath,
      sourceRelativePath: file.relativePath,
      ...untitledOf(scope, file, tab.entityId),
      documentVersion: documentVersionOf(scope, tab.entityId)
    }
  }
  return {
    ...common,
    type: 'file',
    title: editorTabFileName(file.relativePath, file.filePath) || 'File',
    language: file.language,
    mode: 'edit'
  }
}

/** The source is the open edit tab the preview names; with that tab closed, the preview itself. */
function markdownPreviewRow(
  tab: LayoutContentTab,
  preview: LayoutEditorView['file'],
  sourceFileId: string | undefined,
  scope: EditorRowScope
): RuntimeMobileSessionMarkdownTab {
  const sourceShown =
    sourceFileId !== undefined &&
    scope.workspace.tabs.some((other) => other.kind === 'editor' && other.entityId === sourceFileId)
  const source = sourceShown ? editorTabFile(scope.workspace, sourceFileId) : undefined
  const sourceId = source && sourceFileId ? sourceFileId : tab.entityId
  const sourceFile = source ?? preview
  const untitled = untitledOf(scope, source, sourceId)
  return {
    type: 'markdown',
    id: tab.id,
    title: editorTabFileName(preview.relativePath, preview.filePath) || 'Markdown',
    filePath: preview.filePath,
    relativePath: preview.relativePath,
    language: 'markdown',
    mode: 'markdown-preview',
    // A preview holds no draft of its own; its source's draft makes it dirty.
    isDirty: source && sourceFileId ? hasDraft(scope, source, sourceFileId) : false,
    sourceFileId: sourceId,
    sourceFilePath: sourceFile.filePath,
    sourceRelativePath: sourceFile.relativePath,
    ...untitled,
    documentVersion: documentVersionOf(scope, sourceId),
    ...tabRowProps(tab, scope, preview, untitled.isUntitled === true),
    ...editorRowHost(preview)
  }
}

/** A diff tab's row from its view; a combined diff (display labels as paths) is not listed. */
export function diffTabRow(
  tab: LayoutContentTab,
  scope: EditorRowScope
): RuntimeMobileSessionFileTab | null {
  const editorView = scope.workspace.editorViews?.[tab.id]
  if (editorView?.view.mode !== 'diff') {
    return null
  }
  const { diffSource } = editorView.view
  if (isCombinedDiffSource(diffSource)) {
    return null
  }
  const { file } = editorView
  return {
    type: 'file',
    id: tab.id,
    title: editorTabFileName(file.relativePath, file.filePath) || 'File',
    filePath: file.filePath,
    relativePath: file.relativePath,
    language: file.language,
    mode: 'diff',
    ...(diffSource === 'staged' || diffSource === 'unstaged' ? { diffSource } : {}),
    ...(diffSource === 'staged' && editorView.view.branchOldPath
      ? { oldPath: editorView.view.branchOldPath }
      : {}),
    // The model holds no unsaved edit of a diff's modified side; only a client's report has one.
    isDirty: scope.reportedEditorFiles?.[tab.entityId]?.isDirty === true,
    ...tabRowProps(tab, scope, file),
    ...editorRowHost(file)
  }
}
