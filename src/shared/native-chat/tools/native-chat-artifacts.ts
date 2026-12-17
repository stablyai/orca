import type { NativeChatArtifact, NativeChatTurnDiff } from './native-chat-turn-diffs'

export type ArtifactSnapshot = ReadonlyMap<string, { size: number; mtime: number }>

export function artifactCandidate(path: string): boolean {
  return (
    !/[\\:]/.test(path) &&
    !Array.from(path).some((c) => c.charCodeAt(0) < 32) &&
    !path
      .split('/')
      .some((part) => !part || part.startsWith('.') || part.toLowerCase() === 'node_modules') &&
    /\.(?:png|jpe?g|webp|gif|bmp|tiff?|pdf|docx?|xlsx?|pptx?|odt|ods|zip)$/i.test(path)
  )
}

export function changedArtifacts(
  before: ArtifactSnapshot,
  after: ArtifactSnapshot
): NativeChatArtifact[] {
  const files: NativeChatArtifact[] = []
  let remaining = 100 * 1024 * 1024
  for (const [path, { size, mtime }] of after) {
    const prior = before.get(path)
    if (
      (prior?.mtime === mtime && prior.size === size) ||
      size < 0 ||
      size > Math.min(remaining, 25 * 1024 * 1024)
    ) {
      continue
    }
    files.push({
      contentKind: 'bytes',
      path,
      size,
      edits: [],
      target: null,
      added: 0,
      removed: 0,
      truncated: false,
      deleted: false
    })
    remaining -= size
    if (files.length === 20) {
      break
    }
  }
  return files
}

export function withArtifacts(
  diff: NativeChatTurnDiff | undefined,
  artifacts: NativeChatArtifact[],
  key: (path: string) => string
): NativeChatTurnDiff {
  const paths = new Set(artifacts.map((file) => key(file.path)))
  const text = diff?.files.filter((file) => !paths.has(key(file.path))) ?? []
  return {
    files: [...text, ...artifacts],
    added: text.reduce((sum, file) => sum + file.added, 0),
    removed: text.reduce((sum, file) => sum + file.removed, 0),
    truncated: diff?.truncated ?? false
  }
}
