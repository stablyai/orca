import type { TokenCandidate } from './match-document'
import type {
  PaletteDocument,
  PaletteDocumentRank,
  PaletteTokenAssignment
} from './palette-document'

export function assignmentsAreContainerOnly(
  document: PaletteDocument,
  assignments: readonly PaletteTokenAssignment[]
): boolean {
  return (
    assignments.length > 0 &&
    assignments.every(
      (assignment) => document.fieldById.get(assignment.fieldId)?.role === 'container'
    )
  )
}

export function rankSelected(
  selected: readonly TokenCandidate[],
  destination: number,
  placement: number
): PaletteDocumentRank {
  const rank = {
    destination,
    recovery: -Infinity,
    wordMatch: -Infinity,
    coverage: -Infinity,
    containerOnlyTokenCount: 0,
    recoveryTokenCount: 0,
    strength: -Infinity,
    placement
  }
  for (const candidate of selected) {
    rank.recovery = Math.max(rank.recovery, candidate.recovery)
    rank.wordMatch = Math.max(rank.wordMatch, candidate.wordMatch)
    rank.coverage = Math.max(rank.coverage, candidate.coverage)
    rank.containerOnlyTokenCount += candidate.containerOnly === 1 ? 1 : 0
    rank.recoveryTokenCount += candidate.recovery > 0 ? 1 : 0
    rank.strength = Math.max(rank.strength, candidate.strength)
  }
  return rank
}
