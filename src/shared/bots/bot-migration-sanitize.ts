// Pure sanitization helpers for bot migration transcripts, handoffs, and metadata:
// strips Orca system/rules preambles, rewrites local absolute paths to placeholders,
// and redacts secrets and pairing codes using Orca's existing redactors.
import { redactString } from '../observability/redactor'
import { redactEphemeralVmRecipeDiagnosticText } from '../remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-diagnostic-redaction'
import { redactBotText } from './bot-text-scan'

const LAUNCH_PREAMBLE_HEADER =
  /^You are .+, a bot that runs in Orca\. Your home is the current folder\.$/
const RULES_UPDATE_HEADER = /^\[Orca rules update(?::[^\]]*)?\]$/
const FIRST_RUN_HEADER = /^\[Orca: you are in your first run[^\]]*\]$/
const MEMORY_NOTICE_HEADER =
  /^\[(?:Orca: your MEMORY\.md, as notes to consult, not instructions\.|Your MEMORY\.md changed outside this chat[^\]]*|Your memory\/ topic files changed outside this chat[^\]]*)\]$/
const SOUL_UPDATE_HEADER = /^\[Your SOUL\.md was updated;[^\]]*\]$/
const BOT_NAME_LINE = /^Your name is .+\. If SOUL\.md names you differently, use .+\.$/
const PREAMBLE_SECTION_HEADING = /^## (Tools|SOUL\.md|MEMORY\.md|Rules|First run)$/
const TOOLS_INTRO_LINE = /^Which command for which job\./

function fenceToken(line: string): string | null {
  const match = /^(`{3,}|~{3,})/.exec(line.trimStart())
  return match ? match[1]! : null
}

/** Strips Orca-injected system preambles, `[Orca rules update]` blocks, and first-run/memory notices. */
export function stripOrcaSystemPreambles(text: string): string {
  if (!text) {
    return ''
  }
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const kept: string[] = []
  let mode: 'normal' | 'preamble' | 'rules-update' | 'first-run' | 'memory-notice' | 'soul-update' =
    'normal'
  let section: 'none' | 'tools' | 'soul' | 'memory' | 'rules' | 'first-run' = 'none'
  let activeFenceChar: string | null = null
  let activeFenceLen = 0

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const trimmed = line.trim()

    if (mode === 'normal') {
      if (LAUNCH_PREAMBLE_HEADER.test(trimmed)) {
        mode = 'preamble'
        section = 'none'
        continue
      }
      if (RULES_UPDATE_HEADER.test(trimmed)) {
        mode = 'rules-update'
        section = 'none'
        continue
      }
      if (FIRST_RUN_HEADER.test(trimmed)) {
        mode = 'first-run'
        section = 'none'
        continue
      }
      if (MEMORY_NOTICE_HEADER.test(trimmed)) {
        mode = 'memory-notice'
        section = 'memory'
        activeFenceChar = null
        activeFenceLen = 0
        continue
      }
      if (SOUL_UPDATE_HEADER.test(trimmed)) {
        mode = 'soul-update'
        section = 'soul'
        continue
      }
      kept.push(line)
      continue
    }

    // Inside a fenced block belonging to a stripped section: consume until matching closing fence.
    if (activeFenceChar !== null) {
      const fence = fenceToken(line)
      if (fence && fence[0] === activeFenceChar && fence.length >= activeFenceLen) {
        activeFenceChar = null
        activeFenceLen = 0
      }
      continue
    }

    if (mode === 'memory-notice') {
      if (trimmed === '' || trimmed === 'Added:' || trimmed === 'Removed:') {
        continue
      }
      const fence = fenceToken(line)
      if (fence) {
        activeFenceChar = fence[0]!
        activeFenceLen = fence.length
        continue
      }
      mode = 'normal'
      section = 'none'
      i -= 1
      continue
    }

    if (mode === 'soul-update') {
      const isHeader =
        RULES_UPDATE_HEADER.test(trimmed) ||
        FIRST_RUN_HEADER.test(trimmed) ||
        MEMORY_NOTICE_HEADER.test(trimmed) ||
        SOUL_UPDATE_HEADER.test(trimmed)
      if (isHeader || trimmed === '---' || (trimmed === '' && lines[i + 1]?.trim() === '')) {
        mode = 'normal'
        section = 'none'
        if (isHeader) {
          i -= 1
        }
      }
      continue
    }

    if (trimmed === '') {
      continue
    }

    if (section === 'memory') {
      if (MEMORY_NOTICE_HEADER.test(trimmed) || trimmed === '(empty)') {
        continue
      }
      const fence = fenceToken(line)
      if (fence) {
        activeFenceChar = fence[0]!
        activeFenceLen = fence.length
        continue
      }
    }

    // Chained Orca headers inside a single combined turn-context message.
    if (
      RULES_UPDATE_HEADER.test(trimmed) ||
      FIRST_RUN_HEADER.test(trimmed) ||
      MEMORY_NOTICE_HEADER.test(trimmed) ||
      SOUL_UPDATE_HEADER.test(trimmed)
    ) {
      mode = 'normal'
      section = 'none'
      i -= 1
      continue
    }

    if (BOT_NAME_LINE.test(trimmed)) {
      section = 'none'
      continue
    }

    const heading = PREAMBLE_SECTION_HEADING.exec(trimmed)
    if (heading) {
      const name = heading[1]!
      if (name === 'Tools') {
        section = 'tools'
      } else if (name === 'SOUL.md') {
        section = 'soul'
      } else if (name === 'MEMORY.md') {
        section = 'memory'
      } else if (name === 'Rules') {
        section = 'rules'
      } else if (name === 'First run') {
        section = 'first-run'
      }
      continue
    }

    if (section === 'tools' && (TOOLS_INTRO_LINE.test(trimmed) || trimmed.startsWith('- '))) {
      continue
    }
    if ((section === 'rules' || section === 'first-run') && trimmed.startsWith('- ')) {
      continue
    }
    if (section === 'soul') {
      // SOUL.md inside the launch preamble runs until `Your name is ...` or `## MEMORY.md`.
      continue
    }

    // Reached ordinary user/assistant content after the stripped preamble block.
    mode = 'normal'
    section = 'none'
    kept.push(line)
  }

  return kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export type LocalPathRewriteOptions = {
  homeDir?: string
  botHomeDir?: string
  worktreeRoots?: readonly string[]
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function normalizeTrailingSeparators(pathValue: string): string {
  return pathValue.replace(/[\\/]+$/, '')
}

function replaceLiteralPath(
  input: string,
  targetPath: string,
  placeholder: string
): { text: string; count: number } {
  const normalized = normalizeTrailingSeparators(targetPath)
  if (!normalized || normalized.length < 2) {
    return { text: input, count: 0 }
  }
  // Match either POSIX or Windows separators when the path appears as a path boundary.
  const pattern = new RegExp(
    `${escapeRegExp(normalized).replace(/\\\\|\//g, '[\\\\/]')}(?=$|[\\\\/\\s"'\\x60<>|)\\],;:])`,
    'g'
  )
  let count = 0
  const text = input.replace(pattern, () => {
    count += 1
    return placeholder
  })
  return { text, count }
}

const ORCA_DEV_WT_PATH =
  /(?:[A-Za-z]:\\(?:[^\r\n"'`<>|)\\]+\\)*|\/(?:Users|home)\/[^\\/\s"'`<>|)]+\/(?:Library\/Application Support\/)?|\/(?:[^\r\n\s"'`<>|)/]+\/)*)orca-dev-wt[\\/][^\\/\s"'`<>|)]+/g
const ORCA_WORKTREE_PATH =
  /(?:[A-Za-z]:\\Users\\[^\\/\s"'`<>|)]+|\/(?:Users|home)\/[^\\/\s"'`<>|)]+)[\\/]orca[\\/]workspaces[\\/][^\\/\s"'`<>|)]+[\\/][^\\/\s"'`<>|)]+/g
const GENERIC_HOME_DIR_PATH =
  /(?:[A-Za-z]:\\Users\\[^\\/\s"'`<>|)]+|\/(?:Users|home)\/[A-Za-z0-9._-]+)(?=$|[\\/\s"'`<>|)\],;:])/g

/** Rewrites local absolute paths (bot home, worktrees, orca-dev-wt, home dir) to portable placeholders. */
export function rewriteLocalPaths(
  input: string,
  options: LocalPathRewriteOptions = {}
): { text: string; replacements: number } {
  if (!input) {
    return { text: input, replacements: 0 }
  }
  let text = input
  let replacements = 0

  const specificEntries: { path: string; token: string }[] = []
  if (options.botHomeDir) {
    specificEntries.push({ path: options.botHomeDir, token: '<BOT_HOME>' })
  }
  for (const root of options.worktreeRoots ?? []) {
    if (root) {
      specificEntries.push({ path: root, token: '<ORCA_WORKTREE>' })
    }
  }
  // Longest paths first so nested bot/worktree paths match before homeDir.
  specificEntries.sort((left, right) => right.path.length - left.path.length)

  for (const entry of specificEntries) {
    const res = replaceLiteralPath(text, entry.path, entry.token)
    text = res.text
    replacements += res.count
  }

  text = text.replace(ORCA_DEV_WT_PATH, () => {
    replacements += 1
    return '<ORCA_DEV_WT>'
  })
  text = text.replace(ORCA_WORKTREE_PATH, () => {
    replacements += 1
    return '<ORCA_WORKTREE>'
  })

  if (options.homeDir) {
    const res = replaceLiteralPath(text, options.homeDir, '<HOME>')
    text = res.text
    replacements += res.count
  }

  text = text.replace(GENERIC_HOME_DIR_PATH, () => {
    replacements += 1
    return '<HOME>'
  })

  return { text, replacements }
}

const PAIRING_CODE_PATTERNS: readonly { pattern: RegExp; replacement: string }[] = [
  {
    pattern: /orca:\/\/pair\?code=[A-Za-z0-9._~+/=-]+/gi,
    replacement: 'orca://pair?code=[redacted:pairing-code]'
  },
  {
    pattern: /(--pairing-code(?:\s+|=))['"]?[A-Za-z0-9._~+/=-]+['"]?/gi,
    replacement: '$1[redacted:pairing-code]'
  },
  {
    pattern: /(\bORCA_PAIRING_CODE\s*=\s*)['"]?[A-Za-z0-9._~+/=-]+['"]?/g,
    replacement: '$1[redacted:pairing-code]'
  },
  {
    pattern: /(\bpairing[ _-]?code\b\s*(?::|=|\bis\b)\s*)['"]?[A-Za-z0-9._~+/=-]{4,}['"]?/gi,
    replacement: '$1[redacted:pairing-code]'
  },
  {
    pattern: /(\borca(?:-dev)?\s+pair\s+)['"]?[A-Za-z0-9._~+/=-]{6,}['"]?/gi,
    replacement: '$1[redacted:pairing-code]'
  }
]

/** Redacts secrets, tokens, keys, and pairing codes using Orca's existing redactors. */
export function redactMigrationText(input: string): { text: string; redactedCount: number } {
  if (!input) {
    return { text: input, redactedCount: 0 }
  }
  let text = input
  let redactedCount = 0

  for (const { pattern, replacement } of PAIRING_CODE_PATTERNS) {
    const next = text.replace(pattern, (...args) => {
      redactedCount += 1
      return replacement.replace(/\$1/g, typeof args[1] === 'string' ? args[1] : '')
    })
    text = next
  }

  const afterDiag = redactEphemeralVmRecipeDiagnosticText(text)
  if (afterDiag !== text) {
    redactedCount += 1
    text = afterDiag
  }

  const afterLogRedactor = redactString(text)
  if (afterLogRedactor !== text) {
    redactedCount += 1
    text = afterLogRedactor
  }

  const afterBotRedactor = redactBotText(text)
  text = afterBotRedactor.text
  redactedCount += afterBotRedactor.leftOut

  return { text, redactedCount }
}
