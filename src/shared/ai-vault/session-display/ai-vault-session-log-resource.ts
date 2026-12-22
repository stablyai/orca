import type { AiVaultAgent, AiVaultSession } from '../contracts/ai-vault-types'
import { getRuntimePathBasename } from '../../file-access/cross-platform-path'
import { isOrcaJournalSessionPath } from './orca-journal-session-path'

export function clineMessagesPathForMetadata(filePath: string): string {
  return filePath.endsWith('.json') ? `${filePath.slice(0, -'.json'.length)}.messages.json` : ''
}

export function kiroTranscriptPathForMetadata(filePath: string): string {
  return filePath.endsWith('.json') ? `${filePath}l` : ''
}

export function kiroV3TranscriptPathForManifest(filePath: string): string {
  return getRuntimePathBasename(filePath) === 'session.json'
    ? replaceSessionFileName(filePath, 'messages.jsonl')
    : ''
}

/** Legacy Grok rows are sessions/<group>/<id>/summary.json; agent-host rows are their own .jsonl. */
export function isGrokLegacySummaryPath(filePath: string): boolean {
  return getRuntimePathBasename(filePath) === 'summary.json'
}

export function grokTranscriptPathForMetadata(filePath: string): string {
  return replaceSessionFileName(filePath, 'chat_history.jsonl')
}

export function rovoTranscriptPathForMetadata(filePath: string): string {
  return replaceSessionFileName(filePath, 'session_context.json')
}

export function freehandJournalPathForManifest(filePath: string): string {
  if (getRuntimePathBasename(filePath) !== 'session.json') {
    return ''
  }
  const sep = filePath.includes('\\') && !filePath.includes('/') ? '\\' : '/'
  return replaceSessionFileName(filePath, `log${sep}journal.jsonl`)
}

function replaceSessionFileName(filePath: string, fileName: string): string {
  const basename = getRuntimePathBasename(filePath)
  return `${filePath.slice(0, -basename.length)}${fileName}`
}

type LogFileResolver = (filePath: string) => string | null

const jsonlLog: LogFileResolver = (filePath) => (/\.jsonl$/i.test(filePath) ? filePath : null)
const jsonLog: LogFileResolver = (filePath) => (/\.json$/i.test(filePath) ? filePath : null)

// Storage locators may name metadata or a shared database, rather than one conversation's log.
const logFileResolvers = {
  claude: jsonlLog,
  codebuddy: jsonlLog,
  qoder: jsonlLog,
  codex: jsonlLog,
  hermes: () => null,
  pi: jsonlLog,
  omp: jsonlLog,
  'prime-agent': jsonlLog,
  cursor: jsonlLog,
  gemini: (filePath) => jsonLog(filePath) ?? jsonlLog(filePath),
  antigravity: jsonlLog,
  rovo: (filePath) =>
    getRuntimePathBasename(filePath) === 'metadata.json'
      ? rovoTranscriptPathForMetadata(filePath)
      : null,
  copilot: jsonlLog,
  opencode: () => null,
  opencode2: () => null,
  zcode: () => null,
  grok: (filePath) =>
    isGrokLegacySummaryPath(filePath)
      ? grokTranscriptPathForMetadata(filePath)
      : jsonlLog(filePath),
  openclaw: jsonlLog,
  devin: jsonLog,
  droid: jsonlLog,
  cline: (filePath) => clineMessagesPathForMetadata(filePath) || null,
  // The primary wire path requires state contents unavailable in a History row.
  kimi: () => null,
  muse: jsonlLog,
  jcode: jsonLog,
  kiro: (filePath) =>
    kiroV3TranscriptPathForManifest(filePath) || kiroTranscriptPathForMetadata(filePath) || null,
  // Compressed .jsonl.zstd DSH logs cannot open as plain text in Monaco; match Codex's .jsonl-only policy.
  dsh: jsonlLog,
  // Freehand transcripts live in log/journal.jsonl or fallback messages.json; rely on scanner-verified logFilePath so missing journals stay hidden.
  freehand: () => null
} satisfies Record<AiVaultAgent, LogFileResolver>

export function aiVaultSessionLogFilePath(
  session: Pick<AiVaultSession, 'agent' | 'filePath' | 'logFilePath'>
): string | null {
  const filePath = session.filePath.trim()
  if (!filePath || isOrcaJournalSessionPath(filePath)) {
    return null
  }
  if (session.logFilePath !== undefined) {
    const resolved = session.logFilePath?.trim() ?? ''
    return resolved.length > 0 ? resolved : null
  }
  return logFileResolvers[session.agent](filePath)
}
