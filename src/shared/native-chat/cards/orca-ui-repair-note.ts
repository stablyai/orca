// After a turn, the cards it wrote that Orca can't draw: checked against the chat's earlier cards,
// and told back to the agent once, as a visible note listing A2UI VALIDATION_FAILED paths.

import {
  ORCA_UI_FILE_MAX_LENGTH,
  orcaUiIssue,
  parseOrcaUiBlock,
  type OrcaUiIssue
} from './orca-ui-block'
import { orcaUiBlocksOf } from './orca-ui-fence'
import { orcaUiMessageSurfaceId } from './orca-ui-catalog'
import { applyOrcaUiMessages, orcaUiSurfaceIssues, type OrcaUiSurfaces } from './orca-ui-surface'

/** Opens every repair note, so a turn answering one is never checked again (no repair loops). */
export const ORCA_UI_REPAIR_NOTE_PREFIX = '↳ Some cards in your last reply could not be shown.'

const MAX_LISTED = 20

export type OrcaUiBlockIssues = { block: number; issues: OrcaUiIssue[] }

/** Each card source (inline text, or a file's contents, null when unreadable) of a message. */
export type OrcaUiCardSources = (file: string) => string | null

function blockSources(
  text: string,
  readFile: OrcaUiCardSources | null
): { source: string; maxLength?: number; file?: string }[] {
  return orcaUiBlocksOf(text).flatMap((block) => {
    if (block.kind === 'inline') {
      return [{ source: block.source }]
    }
    if (!readFile) {
      return []
    }
    const contents = readFile(block.file)
    // An unreadable file is reported as its own problem, so the agent writes it again.
    return [{ source: contents ?? '', maxLength: ORCA_UI_FILE_MAX_LENGTH, file: block.file }]
  })
}

/**
 * Problems in the turn's cards, given the replies before it so updates to old cards resolve. With
 * `earlierReplies` null (not read), an update naming a surface the turn didn't make isn't reported.
 */
export function orcaUiTurnIssues(
  earlierReplies: readonly string[] | null,
  turnReplies: readonly string[],
  readFile: OrcaUiCardSources | null = null
): OrcaUiBlockIssues[] {
  const surfaces: OrcaUiSurfaces = new Map()
  for (const text of earlierReplies ?? []) {
    for (const { source, maxLength } of blockSources(text, readFile)) {
      applyOrcaUiMessages(surfaces, parseOrcaUiBlock(source, true, maxLength).messages)
    }
  }
  const found = new Map<number, OrcaUiIssue[]>()
  const add = (block: number, issues: readonly OrcaUiIssue[]): void => {
    if (issues.length > 0) {
      const list = found.get(block)
      if (list) {
        list.push(...issues)
      } else {
        found.set(block, [...issues])
      }
    }
  }
  // Each surface's last block in the turn: a card may take several blocks to finish, so whether
  // it can draw is judged once the turn is over, against the block that left it that way.
  const lastBlock = new Map<string, number>()
  let block = 0
  for (const text of turnReplies) {
    for (const { source, maxLength, file } of blockSources(text, readFile)) {
      block += 1
      if (file !== undefined && source === '') {
        add(block, [
          orcaUiIssue(
            `${file} can't be read from ORCA_CHAT_SCRATCH_DIR (missing, not a file, or over 512 KB)`
          )
        ])
        continue
      }
      const parsed = parseOrcaUiBlock(source, true, maxLength)
      const applied = applyOrcaUiMessages(surfaces, parsed.messages).filter(
        (issue) =>
          earlierReplies !== null ||
          !issue.path.endsWith('/surfaceId') ||
          surfaces.has(issue.surfaceId)
      )
      add(block, [...parsed.issues, ...applied])
      for (const message of parsed.messages) {
        lastBlock.set(orcaUiMessageSurfaceId(message), block)
      }
    }
  }
  for (const [surfaceId, at] of lastBlock) {
    const surface = surfaces.get(surfaceId)
    add(at, surface ? orcaUiSurfaceIssues(surface) : [])
  }
  return [...found]
    .sort(([a], [b]) => a - b)
    .map(([at, issues]) => ({
      block: at,
      issues: uniqueIssues(issues)
    }))
}

function uniqueIssues(issues: readonly OrcaUiIssue[]): OrcaUiIssue[] {
  const seen = new Set<string>()
  return issues.filter((issue) => {
    const key = `${issue.surfaceId}\u0000${issue.path}\u0000${issue.message}`
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}

/** The one note sent back for a turn's broken cards. */
export function orcaUiRepairNote(found: readonly OrcaUiBlockIssues[]): string {
  const errors = found
    .flatMap(({ block, issues }) =>
      issues.map(({ code, surfaceId, path, message, messageIndex }) => ({
        block,
        ...(messageIndex === null ? {} : { message: messageIndex }),
        error: { code, surfaceId, path, message }
      }))
    )
    .slice(0, MAX_LISTED)
  return [
    ORCA_UI_REPAIR_NOTE_PREFIX,
    'Fix these A2UI errors and send each corrected card again in a new ```orca-ui block with a new surfaceId. `block` counts cards in your reply from 1; `message` counts A2UI messages in that block from 0.',
    '',
    '```json',
    JSON.stringify(errors, null, 1),
    '```'
  ].join('\n')
}

export function isOrcaUiRepairNote(text: string): boolean {
  return text.startsWith(ORCA_UI_REPAIR_NOTE_PREFIX)
}
