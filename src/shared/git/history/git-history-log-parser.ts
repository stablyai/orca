import type { GitHistoryItem, GitHistoryItemRef } from './git-history-types'
import { iterateNulDelimitedFields } from '../commands/nul-delimited-fields'

const GIT_HISTORY_DECORATION_SEPARATOR = '\x1f'
const GIT_HISTORY_LEGACY_DECORATION_SEPARATOR = ', '

// Git <2.43 echoes %(decorate:...) with exit 0, requiring %D fallback. Both need --decorate=full for parseable refs.
export const GIT_HISTORY_COMMIT_FORMAT =
  '%H%n%aN%n%aE%n%at%n%ct%n%P%n%(decorate:prefix=,suffix=,separator=%x1f)%n%D%n%B'

// Why exact-match: no ref name may contain the \x1f an old Git echoes here.
const UNEXPANDED_DECORATE_PLACEHOLDER = `%(decorate:prefix=,suffix=,separator=${GIT_HISTORY_DECORATION_SEPARATOR})`

export function shortGitHash(hash: string): string {
  return hash.slice(0, 7)
}

function commitSubject(message: string): string {
  const newline = message.indexOf('\n')
  const firstLine = (newline === -1 ? message : message.slice(0, newline)).trim()
  return firstLine || '(no commit message)'
}

function parseGitDecorationRefs(
  raw: string,
  revision: string,
  separator: string
): GitHistoryItemRef[] {
  if (!raw.trim()) {
    return []
  }

  const refs: GitHistoryItemRef[] = []
  // Why passed in: a lone decoration carries no separator, so sniffing `raw` split `feat,one`.
  const parts = raw.includes(separator) ? raw.split(separator) : [raw]

  for (const part of parts) {
    const ref = part.trim()
    if (!ref || ref === 'HEAD' || /^refs\/remotes\/[^/]+\/HEAD(?:\s|$)/.test(ref)) {
      continue
    }

    if (ref.startsWith('HEAD -> refs/heads/')) {
      refs.push({
        id: ref.slice('HEAD -> '.length),
        name: ref.slice('HEAD -> refs/heads/'.length),
        revision,
        category: 'branches'
      })
      continue
    }

    if (ref.startsWith('refs/heads/')) {
      refs.push({
        id: ref,
        name: ref.slice('refs/heads/'.length),
        revision,
        category: 'branches'
      })
      continue
    }

    if (ref.startsWith('refs/remotes/')) {
      refs.push({
        id: ref,
        name: ref.slice('refs/remotes/'.length),
        revision,
        category: 'remote branches'
      })
      continue
    }

    if (ref.startsWith('tag: refs/tags/')) {
      refs.push({
        id: ref.slice('tag: '.length),
        name: ref.slice('tag: refs/tags/'.length),
        revision,
        category: 'tags'
      })
    }
  }

  return refs.length > 1 ? refs.sort(compareGitHistoryItemRefsByCategory) : refs
}

export function compareGitHistoryItemRefsByCategory(
  ref1: GitHistoryItemRef,
  ref2: GitHistoryItemRef
): number {
  const order = (ref: GitHistoryItemRef): number => {
    if (ref.id.startsWith('refs/heads/')) {
      return 1
    }
    if (ref.id.startsWith('refs/remotes/')) {
      return 2
    }
    if (ref.id.startsWith('refs/tags/')) {
      return 3
    }
    return 99
  }

  const categoryOrder = order(ref1) - order(ref2)
  return categoryOrder || ref1.name.localeCompare(ref2.name)
}

// With -z, --shortstat prints after a record's NUL, so it leads the next record (or trails the last).
const SHORTSTAT_PREFIX =
  /^ *(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?[^\n]*\n*/

function takeLeadingShortstat(record: string, previous: GitHistoryItem | undefined): string {
  const match = SHORTSTAT_PREFIX.exec(record)
  if (!match) {
    return record
  }
  if (previous) {
    previous.statistics = {
      files: Number(match[1]),
      insertions: Number(match[2] ?? 0),
      deletions: Number(match[3] ?? 0)
    }
  }
  return record.slice(match[0].length)
}

export function parseGitHistoryLog(stdout: string): GitHistoryItem[] {
  const items: GitHistoryItem[] = []
  for (const rawRecord of iterateNulDelimitedFields(stdout)) {
    if (!rawRecord) {
      continue
    }
    const line = rawRecord.startsWith('\n') ? rawRecord.replace(/^\n+/, '') : rawRecord
    const record =
      line.startsWith(' ') || /^[0-9]/.test(line) ? takeLeadingShortstat(line, items.at(-1)) : line
    if (!record.trim()) {
      continue
    }

    let messageStart = 0
    const field = (skip = false): string => {
      const start = messageStart
      const newline = record.indexOf('\n', start)
      messageStart = newline === -1 ? record.length : newline + 1
      return skip ? '' : record.slice(start, newline === -1 ? record.length : newline)
    }
    const hash = field().trim()
    if (!/^[0-9a-fA-F]{40,64}$/.test(hash)) {
      continue
    }

    const authorName = field()
    const authorEmail = field()
    const authorDateSeconds = Number.parseInt(field(), 10)
    field(true) // committer timestamp
    const parents = field().trim()
    const decorateField = field()
    const isLegacyGit = decorateField === UNEXPANDED_DECORATE_PLACEHOLDER
    const legacyDecorations = field(!isLegacyGit)
    const decorations = isLegacyGit ? legacyDecorations : decorateField
    const message = record.slice(messageStart).replace(/\n$/, '')

    items.push({
      id: hash,
      parentIds: parents ? (parents.includes(' ') ? parents.split(' ') : [parents]) : [],
      subject: commitSubject(message),
      message,
      author: authorName || undefined,
      authorEmail: authorEmail || undefined,
      displayId: shortGitHash(hash),
      timestamp: Number.isFinite(authorDateSeconds) ? authorDateSeconds * 1000 : undefined,
      references: parseGitDecorationRefs(
        decorations,
        hash,
        isLegacyGit ? GIT_HISTORY_LEGACY_DECORATION_SEPARATOR : GIT_HISTORY_DECORATION_SEPARATOR
      )
    })
  }
  return items
}

export function gitHistoryRefFromFullName(
  fullName: string | null,
  fallbackName: string,
  revision: string
): GitHistoryItemRef {
  const id = fullName || fallbackName
  if (id.startsWith('refs/heads/')) {
    return {
      id,
      name: id.slice('refs/heads/'.length),
      revision,
      category: 'branches'
    }
  }
  if (id.startsWith('refs/remotes/')) {
    return {
      id,
      name: id.slice('refs/remotes/'.length),
      revision,
      category: 'remote branches'
    }
  }
  if (id.startsWith('refs/tags/')) {
    return {
      id,
      name: id.slice('refs/tags/'.length),
      revision,
      category: 'tags'
    }
  }
  return {
    id,
    name: fallbackName || shortGitHash(revision),
    revision,
    category: 'commits'
  }
}
