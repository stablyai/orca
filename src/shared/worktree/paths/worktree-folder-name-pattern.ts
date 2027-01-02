/** `{salt}` is Orca's collision suffix: empty on the first try, then `-2`, `-3`, ... */
export const DEFAULT_WORKTREE_FOLDER_NAME_PATTERN = '{name}{salt}'
export const WORKTREE_FOLDER_NAME_PATTERN_MAX_LENGTH = 64

const PLACEHOLDERS = ['repo', 'name', 'salt'] as const
export type WorktreeFolderNamePlaceholder = (typeof PLACEHOLDERS)[number]

export type WorktreeFolderNamePatternPart =
  | { kind: 'literal'; text: string }
  | { kind: 'placeholder'; name: WorktreeFolderNamePlaceholder }

export type WorktreeFolderNamePatternIssue =
  | { kind: 'empty' }
  | { kind: 'too-long' }
  | { kind: 'unclosed-placeholder' }
  | { kind: 'stray-brace' }
  | { kind: 'unknown-placeholder'; placeholder: string }
  | { kind: 'duplicate-placeholder'; placeholder: WorktreeFolderNamePlaceholder }
  | { kind: 'missing-name' }
  | { kind: 'invalid-character'; character: string }
  | { kind: 'dot-dot' }

export type ParsedWorktreeFolderNamePattern =
  | { ok: true; parts: WorktreeFolderNamePatternPart[] }
  | { ok: false; issue: WorktreeFolderNamePatternIssue }

// Same characters worktree names keep after sanitization, so literals never add a separator or a Windows-invalid character.
const LITERAL_CHARACTER = /^[\p{L}\p{N}._-]$/u

function findPlaceholder(value: string): WorktreeFolderNamePlaceholder | undefined {
  return PLACEHOLDERS.find((placeholder) => placeholder === value)
}

export function parseWorktreeFolderNamePattern(pattern: string): ParsedWorktreeFolderNamePattern {
  if (!pattern) {
    return { ok: false, issue: { kind: 'empty' } }
  }
  if (pattern.length > WORKTREE_FOLDER_NAME_PATTERN_MAX_LENGTH) {
    return { ok: false, issue: { kind: 'too-long' } }
  }
  const parts: WorktreeFolderNamePatternPart[] = []
  const seen = new Set<WorktreeFolderNamePlaceholder>()
  let literal = ''
  for (let index = 0; index < pattern.length;) {
    const character = String.fromCodePoint(pattern.codePointAt(index)!)
    if (character === '}') {
      return { ok: false, issue: { kind: 'stray-brace' } }
    }
    if (character === '{') {
      const end = pattern.indexOf('}', index)
      const nextOpen = pattern.indexOf('{', index + 1)
      if (end === -1 || (nextOpen !== -1 && nextOpen < end)) {
        return { ok: false, issue: { kind: 'unclosed-placeholder' } }
      }
      const name = findPlaceholder(pattern.slice(index + 1, end))
      if (!name) {
        const placeholder = pattern.slice(index + 1, end)
        return { ok: false, issue: { kind: 'unknown-placeholder', placeholder } }
      }
      if (seen.has(name)) {
        return { ok: false, issue: { kind: 'duplicate-placeholder', placeholder: name } }
      }
      seen.add(name)
      if (literal) {
        parts.push({ kind: 'literal', text: literal })
        literal = ''
      }
      parts.push({ kind: 'placeholder', name })
      index = end + 1
      continue
    }
    if (!LITERAL_CHARACTER.test(character)) {
      return { ok: false, issue: { kind: 'invalid-character', character } }
    }
    literal += character
    if (literal.includes('..')) {
      return { ok: false, issue: { kind: 'dot-dot' } }
    }
    index += character.length
  }
  if (literal) {
    parts.push({ kind: 'literal', text: literal })
  }
  // `{name}` keeps every worktree's folder distinct; without it all of a repo's folders would collide.
  if (!seen.has('name')) {
    return { ok: false, issue: { kind: 'missing-name' } }
  }
  return { ok: true, parts }
}

/** Fills parsed parts; creation and the Settings preview share this so they show the same folder. */
export function fillWorktreeFolderNamePattern(
  parts: WorktreeFolderNamePatternPart[],
  values: Record<WorktreeFolderNamePlaceholder, string>
): string {
  const filled = parts.map((part) => (part.kind === 'literal' ? part.text : values[part.name]))
  // The salt is what makes a retried name unique, so a pattern without it still gets it.
  if (!parts.some((part) => part.kind === 'placeholder' && part.name === 'salt')) {
    filled.push(values.salt)
  }
  return filled
    .join('')
    .replace(/-{2,}/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.-]+|(?<![.-])[.-]+$/g, '')
}
