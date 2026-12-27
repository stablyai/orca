import {
  recognizeAgentProcessFromCommandLine,
  type RecognizedAgentProcess
} from './agent-process-recognition'
import type { TerminalAgent } from '../identity/terminal-agent'

export type ForegroundProcessCandidate = {
  pid: number
  ppid: number
  command: string
  depth: number
  stat?: string
  pgid?: number
  tpgid?: number
  tty?: string
}

export type SelectedForegroundProcess = {
  candidate: ForegroundProcessCandidate
  recognized: RecognizedAgentProcess
}

type ProcessLineageRow = Omit<ForegroundProcessCandidate, 'depth'>

function lazyPidIndex(rows: readonly ProcessLineageRow[]) {
  let index: Map<number, ProcessLineageRow> | undefined
  return () => (index ??= new Map(rows.map((row) => [row.pid, row])))
}

/** Recognized rows; one whose process title replaced its argv (OpenClaude) is headless when a launcher above it is. */
export function recognizeForegroundCandidates<Row extends ProcessLineageRow>(
  candidates: readonly Row[],
  ancestryCandidates: readonly Row[]
): { candidate: Row; recognized: RecognizedAgentProcess }[] {
  return recognizeWithAncestry(candidates, lazyPidIndex(ancestryCandidates))
}

function recognizeWithAncestry<Row extends ProcessLineageRow>(
  candidates: readonly Row[],
  byPid: () => ReadonlyMap<number, ProcessLineageRow>
) {
  const headlessAncestryByAgent = new Map<TerminalAgent, (pid: number) => boolean>()
  const descendsFromHeadlessRun = (pid: number, agent: TerminalAgent): boolean => {
    let test = headlessAncestryByAgent.get(agent)
    if (!test) {
      const candidatesByPid = byPid()
      test = makeAncestorReachabilityTest(
        (ancestorPid) => isHeadlessRunOfAgent(candidatesByPid.get(ancestorPid)?.command, agent),
        candidatesByPid
      )
      headlessAncestryByAgent.set(agent, test)
    }
    return test(pid)
  }
  return candidates.flatMap((candidate) => {
    const recognized = recognizeAgentProcessFromCommandLine(candidate.command, {
      ownsForegroundGroup: () => {
        if (
          candidate.pid !== candidate.pgid ||
          candidate.pid !== candidate.tpgid ||
          !candidate.stat ||
          /^[TtZ]/.test(candidate.stat)
        ) {
          return false
        }
        const rows = byPid()
        // Any ancestor on another terminal means a nested terminal, not this one.
        const seen = new Set<number>()
        for (let up = rows.get(candidate.ppid); up && !seen.has(up.pid); up = rows.get(up.ppid)) {
          if (
            (up.tty && candidate.tty && up.tty !== candidate.tty) ||
            (up.tpgid !== undefined && up.tpgid !== candidate.tpgid)
          ) {
            return false
          }
          seen.add(up.pid)
        }
        // A pipeline sibling can own the input even when the agent leads the group.
        const belongs = makeAncestorReachabilityTest((pid) => pid === candidate.pid, rows)
        return candidates.every((row) => belongs(row.pid))
      }
    })
    if (!recognized) {
      return []
    }
    const hasArguments = /\s/.test(candidate.command.trim())
    return !hasArguments && descendsFromHeadlessRun(candidate.ppid, recognized.agent)
      ? []
      : [{ candidate, recognized }]
  })
}

function isHeadlessRunOfAgent(command: string | undefined, agent: TerminalAgent): boolean {
  return (
    recognizeAgentProcessFromCommandLine(command, { includeHeadlessOneShot: true })?.agent ===
      agent && recognizeAgentProcessFromCommandLine(command) === null
  )
}

/** Prevent vendor helpers from stealing an outer agent’s identity within one process lineage. */
export function selectForegroundProcessCandidate(
  candidates: readonly ForegroundProcessCandidate[],
  ancestryCandidates: readonly ForegroundProcessCandidate[] = candidates
): SelectedForegroundProcess | null {
  const byPid = lazyPidIndex(ancestryCandidates)
  const recognized = recognizeWithAncestry(candidates, byPid)
  if (recognized.length === 0) {
    return null
  }

  const agentNames = new Set(recognized.map(({ recognized: agent }) => agent.agent))
  if (agentNames.size > 1) {
    const outer = [...recognized].sort(
      (left, right) => left.candidate.depth - right.candidate.depth
    )[0]
    if (!outer) {
      return null
    }
    const descendsFromOuter = makeAncestorReachabilityTest(
      (pid) => pid === outer.candidate.pid,
      byPid()
    )
    if (!recognized.every((entry) => descendsFromOuter(entry.candidate.pid))) {
      // Distinct sibling agents do not provide a trustworthy identity.
      return null
    }
    return outer
  }

  return recognized.reduce((best, current) =>
    foregroundCandidateScore(current.candidate) > foregroundCandidateScore(best.candidate)
      ? current
      : best
  )
}

function foregroundCandidateScore(candidate: ForegroundProcessCandidate): number {
  return (candidate.stat?.includes('+') ? 10_000 : 0) + candidate.depth
}

/** Memoize ancestor reachability for one kind of ancestor and process-table snapshot only; rebuild for every fresh capture. */
function makeAncestorReachabilityTest(
  isAncestor: (pid: number) => boolean,
  candidatesByPid: ReadonlyMap<number, ProcessLineageRow>
): (startPid: number) => boolean {
  const reaches = new Map<number, boolean>()
  return (startPid) => {
    let currentPid = startPid
    // Share the verdict across the walk; visited also terminates reparented/wrapped ppid cycles.
    const visited = new Set<number>()
    let matches = false
    while (!visited.has(currentPid)) {
      const cached = reaches.get(currentPid)
      if (cached !== undefined) {
        matches = cached
        break
      }
      visited.add(currentPid)
      if (isAncestor(currentPid)) {
        matches = true
        break
      }
      const current = candidatesByPid.get(currentPid)
      if (!current) {
        break
      }
      currentPid = current.ppid
    }
    for (const pid of visited) {
      reaches.set(pid, matches)
    }
    return matches
  }
}
