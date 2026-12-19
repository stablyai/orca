import { rankedBelowReason, type PlacementVerdict } from './host-placement'
import { formatMib, type WorkNeeds } from './host-resources-contract'

/** Why a start went where it did, and why every other matching host did not get it (arch §8.9). */
export type PlacementExplanation = {
  on: string
  needs: WorkNeeds | null
  chosen: { environmentId: string; name: string; why: string } | null
  others: { environmentId: string; name: string; why: string }[]
  /** What placement did to make room (woke or made a pool member). */
  note?: string
}

export function describeNeeds(needs: WorkNeeds | null): string {
  return needs
    ? `${needs.profile} (${formatMib(needs.ramMib)} RAM, ${formatMib(needs.diskMib)} disk)`
    : 'no declared needs'
}

/** The explanation for a verdict and the host taken (null when none was). */
export function explainPlacement(
  on: string,
  needs: WorkNeeds | null,
  verdict: PlacementVerdict,
  chosenId: string | null
): PlacementExplanation {
  const ordered = verdict.ok ? verdict.ordered : []
  const chosenHost = ordered.find((h) => h.environmentId === chosenId) ?? null
  const chosenLine = verdict.considered.find((c) => c.environmentId === chosenId)
  const others = verdict.considered
    .filter((c) => c.environmentId !== chosenId)
    .map((c) => {
      const host = ordered.find((h) => h.environmentId === c.environmentId)
      const why =
        c.refusal ??
        (host && chosenHost ? rankedBelowReason(chosenHost, host) : 'not taken by the work')
      return { environmentId: c.environmentId, name: c.name, why }
    })
  return {
    on,
    needs,
    chosen:
      chosenId && chosenLine
        ? { environmentId: chosenId, name: chosenLine.name, why: chosenLine.summary }
        : null,
    others
  }
}

/** Plain lines for receipts and worker-show: the chosen host first, then each other host. */
export function formatPlacementExplanation(explanation: PlacementExplanation): string[] {
  const lines = [`Placement (--on ${explanation.on}, needs ${describeNeeds(explanation.needs)}):`]
  lines.push(
    explanation.chosen
      ? `  ✓ ${explanation.chosen.name}: ${explanation.chosen.why}`
      : '  ✗ no host taken'
  )
  for (const other of explanation.others) {
    lines.push(`  · ${other.name}: ${other.why}`)
  }
  if (explanation.note) {
    lines.push(`  ${explanation.note}`)
  }
  return lines
}
