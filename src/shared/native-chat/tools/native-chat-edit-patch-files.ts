import { finalizeEditFile, type NativeChatEditFile } from './native-chat-edit-model'
import { stripBoundedTextMarker } from '../../agent-session/view/structured-agent-session-projection'
import {
  editLinesFromUnifiedPatch,
  summarizeUnifiedPatch,
  unifiedPatchSections,
  type UnifiedPatchSection
} from './native-chat-unified-patch'

/** Header parsing cuts names at a tab and trims them, so such a name would be shown wrong. */
export const UNSAFE_PATCH_HEADER_PATH = /[\t\r\n]|^\s|\s$/

const FILE_COUNT_PATH = /^\d+ files?$/

/** Codex reports a change to several files under the path `N files`, which names no file. */
export function isNativeChatFileCountPath(path: string): boolean {
  return FILE_COUNT_PATH.test(path)
}

/** Strip only final-line Moved to prose. Unanchored matching truncates literal file content and invents renames. */
const MOVE_MARKER = /(?:^|\n)Moved to: (.+)$/

export function splitMoveMarker(patch: string): { body: string; movedTo: string | null } {
  const match = MOVE_MARKER.exec(patch)
  return match?.[1]?.trim()
    ? { body: patch.slice(0, match.index), movedTo: match[1] }
    : { body: patch, movedTo: null }
}

export type NativeChatEditFileSummary = Pick<
  NativeChatEditFile,
  'path' | 'oldPath' | 'changeKind' | 'added' | 'removed' | 'truncated'
>

/** The Diff call's `paths`: every changed file, in patch order, when its path is a count. */
export function nativeChatDiffChangedPaths(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((path): path is string => typeof path === 'string')
    ? value
    : null
}

/** A cut can end the last header inside its name, or before the slash of `b/`. */
function cutHeaderNames(section: UnifiedPatchSection, path: string | undefined): boolean {
  const name = section.oldPath ?? section.path
  return (
    section.fromGitHeader && (name === null || name === 'b' || (path?.startsWith(name) ?? false))
  )
}

/** Whether the sections are the files Codex counted: git-headed, in order, and all of them unless cut. */
function sectionsMatchPaths(
  sections: readonly UnifiedPatchSection[],
  cutHeader: UnifiedPatchSection | null,
  cut: boolean,
  paths: readonly string[]
): boolean {
  const sectionCount = sections.length + (cutHeader ? 1 : 0)
  const countFits = cut
    ? sections.length > 0 && sectionCount <= paths.length
    : sections.length === paths.length
  return (
    countFits &&
    (!cutHeader || cutHeaderNames(cutHeader, paths[sections.length])) &&
    sections.every(
      (section, index) =>
        section.fromGitHeader && (section.oldPath ?? section.path) === paths[index]
    )
  )
}

type ParsedPatchBody =
  | ReturnType<typeof summarizeUnifiedPatch>
  | ReturnType<typeof editLinesFromUnifiedPatch>

function changedFile(
  file: Pick<NativeChatEditFile, 'path' | 'oldPath' | 'changeKind' | 'truncated'>,
  parsed: ParsedPatchBody,
  summaryOnly: boolean
): NativeChatEditFileSummary {
  if (summaryOnly) {
    return {
      ...file,
      added: parsed && 'added' in parsed ? parsed.added : 0,
      removed: parsed && 'removed' in parsed ? parsed.removed : 0
    }
  }
  return finalizeEditFile({
    ...file,
    lines: parsed && 'lines' in parsed ? parsed.lines : [],
    lineNumbersKnown: parsed && 'lineNumbersKnown' in parsed ? parsed.lineNumbersKnown : false
  })
}

export function editFilesFromPatchText(
  patchText: string,
  callerPath: string | null,
  summaryOnly?: false,
  changedPaths?: readonly string[] | null
): NativeChatEditFile[] | null
export function editFilesFromPatchText(
  patchText: string,
  callerPath: string | null,
  summaryOnly: true,
  changedPaths?: readonly string[] | null
): NativeChatEditFileSummary[] | null
export function editFilesFromPatchText(
  patchText: string,
  callerPath: string | null,
  summaryOnly = false,
  changedPaths: readonly string[] | null = null
): NativeChatEditFileSummary[] | null {
  const fileCount =
    callerPath !== null && isNativeChatFileCountPath(callerPath)
      ? Number.parseInt(callerPath, 10)
      : null
  const fallbackPath = fileCount === null ? callerPath : null
  // Strip journal truncation markers so they cannot become numbered content or imply a complete patch.
  const bounded = stripBoundedTextMarker(patchText)
  const moved = splitMoveMarker(bounded.text)
  // Separate files into cards so later rows never inherit the first file’s name.
  const split = unifiedPatchSections(moved.body)
  const cut = bounded.truncated || split.truncated
  const last = split.sections.at(-1)
  const cutHeader = fileCount !== null && cut && last && !last.body.startsWith('@@') ? last : null
  const sections = cutHeader ? split.sections.slice(0, -1) : split.sections
  // A count names no file, so the listed paths have to.
  if (
    fileCount !== null &&
    (changedPaths?.length !== fileCount ||
      !sectionsMatchPaths(sections, cutHeader, cut, changedPaths))
  ) {
    return null
  }
  // Caller path wins for single-file patches; multiple files/rename destinations require headers. Ignore unnamed preambles when counting files.
  const namedSections = sections.filter((section) => section.path !== null).length
  const named = (section: UnifiedPatchSection): string =>
    (namedSections <= 1 && section.oldPath === null
      ? (fallbackPath ?? section.path)
      : (section.path ?? fallbackPath)) ?? 'file'
  const files = sections.flatMap((section, index) => {
    const parsed = summaryOnly
      ? summarizeUnifiedPatch(section.body)
      : editLinesFromUnifiedPatch(section.body)
    if (!parsed && section.path === null) {
      return []
    }
    const file = {
      path: named(section),
      oldPath: section.oldPath,
      changeKind: section.changeKind,
      truncated:
        (cut && (fileCount === null || index === split.sections.length - 1)) ||
        (parsed?.truncated ?? false)
    }
    return [changedFile(file, parsed, summaryOnly)]
  })
  // Files past the cut changed too; only their lines are missing.
  const pastCut = fileCount === null ? [] : (changedPaths ?? []).slice(sections.length)
  for (const path of pastCut) {
    files.push(
      finalizeEditFile({
        path,
        oldPath: null,
        changeKind: 'edited',
        lines: [],
        lineNumbersKnown: false,
        truncated: true
      })
    )
  }
  // The move marker names where the whole patch moved, so it can only speak for
  // a patch describing one file.
  if (moved.movedTo !== null && files.length === 1 && files[0]) {
    const only = files[0]
    return [{ ...only, path: moved.movedTo, oldPath: only.path, changeKind: 'renamed' }]
  }
  // Only trust a bare move marker when Codex would have given literal file contents a header.
  if (
    files.length === 0 &&
    moved.movedTo &&
    fallbackPath &&
    !UNSAFE_PATCH_HEADER_PATH.test(fallbackPath) &&
    fallbackPath !== moved.movedTo &&
    !cut &&
    moved.body.trim() === ''
  ) {
    const file = {
      path: moved.movedTo,
      oldPath: fallbackPath,
      changeKind: 'renamed' as const,
      truncated: false
    }
    return [changedFile(file, null, summaryOnly)]
  }
  return files.length > 0 ? files : null
}
