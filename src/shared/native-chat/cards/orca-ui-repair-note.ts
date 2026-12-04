// After a turn, the cards it wrote that Orca can't draw: checked against the chat's earlier cards,
// and told back to the agent once, as a visible note listing A2UI VALIDATION_FAILED paths.

import { parseOrcaUiBlock, type OrcaUiIssue } from './orca-ui-block'
import { orcaUiBlocksOf } from './orca-ui-fence'
import { orcaUiMessageSurfaceId } from './orca-ui-catalog'
import { applyOrcaUiMessages, orcaUiSurfaceIssues, type OrcaUiSurfaces } from './orca-ui-surface'

/** Opens every repair note, so a turn answering one is never checked again (no repair loops). */
export const ORCA_UI_REPAIR_NOTE_PREFIX = '↳ Some cards in your last reply could not be shown.'

const MAX_LISTED = 20

export type OrcaUiBlockIssues = { block: number; issues: OrcaUiIssue[] }

/** Each card source (inline text, or a file's contents, null when unreadable) of a message. */
export type OrcaUiCardSources = (file: string) => string | null

function blockSources(text: string, readFile: OrcaUiCardSources | null): string[] {
  return orcaUiBlocksOf(text).flatMap((block) => {
    if (block.kind === 'inline') {
      return [block.source]
    }
    const contents = readFile?.(block.file) ?? null
    return contents === null ? [] : [contents]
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
    for (const source of blockSources(text, readFile)) {
      applyOrcaUiMessages(surfaces, parseOrcaUiBlock(source, true).messages)
    }
  }
  const found: OrcaUiBlockIssues[] = []
  let block = 0
  for (const text of turnReplies) {
    for (const source of blockSources(text, readFile)) {
      block += 1
      const parsed = parseOrcaUiBlock(source, true)
      const applied = applyOrcaUiMessages(surfaces, parsed.messages).filter(
        (issue) =>
          earlierReplies !== null ||
          !issue.path.endsWith('/surfaceId') ||
          surfaces.has(issue.surfaceId)
      )
      const touched = new Set(parsed.messages.map(orcaUiMessageSurfaceId))
      const integrity = [...touched].flatMap((surfaceId) => {
        const surface = surfaces.get(surfaceId)
        return surface ? orcaUiSurfaceIssues(surface) : []
      })
      const issues = [...parsed.issues, ...applied, ...integrity]
      if (issues.length > 0) {
        found.push({ block, issues })
      }
    }
  }
  return found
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
