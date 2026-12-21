import { isTestCodePath } from './test-code-path'

// Wider than isTestCodePath, which keeps branch line totals stable: also test support such as mocks, fixtures and stories.
const TEST_SUPPORT_DIRECTORY = /(?:^|[/\\])(?:__fixtures__|__test__|fixtures?|mocks?)[/\\]/i

const TEST_SUPPORT_BASENAME =
  /(?:\.(?:stories|e2e|cy|test-d|spec-d|mocks?|fixtures?)\.[^./\\]+|(?:^|[/\\])(?:vitest|jest)\.setup\.[^./\\]+)$/i

/** Paths the "Hide test files" view hides; display-only, never used for Git actions. */
export function isHideableTestPath(filePath: string): boolean {
  return (
    isTestCodePath(filePath) ||
    TEST_SUPPORT_DIRECTORY.test(filePath) ||
    TEST_SUPPORT_BASENAME.test(filePath)
  )
}

export function withoutHiddenTests<T extends { path: string }>(
  entries: T[],
  hideTestFiles: boolean,
  keepVisiblePath: string | null
): T[] {
  return hideTestFiles
    ? entries.filter((entry) => entry.path === keepVisiblePath || !isHideableTestPath(entry.path))
    : entries
}
