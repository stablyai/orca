import { describe, expect, it } from 'vitest'
import type { AutomationRun, AutomationRunStatus } from './automation-run'
import {
  MAX_SKIPPED_PRECHECK_RUNS_PER_AUTOMATION,
  pruneAutomationRuns
} from './automation-run-retention'

function makeRun(id: string, status: AutomationRunStatus, createdAt: number): AutomationRun {
  return { id, automationId: 'auto-1', status, createdAt, scheduledFor: createdAt } as AutomationRun
}

describe('pruneAutomationRuns', () => {
  it('does not let skipped_precheck rows evict real runs', () => {
    const runs: AutomationRun[] = []
    for (let i = 0; i < 5; i++) {
      runs.push(makeRun(`real-${i}`, 'completed', i))
    }
    for (let i = 0; i < 50; i++) {
      runs.push(makeRun(`skip-${i}`, 'skipped_precheck', 100 + i))
    }

    const kept = pruneAutomationRuns(runs, 10)

    expect(kept.filter((run) => run.status === 'completed')).toHaveLength(5)
    const skipped = kept.filter((run) => run.status === 'skipped_precheck')
    expect(skipped).toHaveLength(MAX_SKIPPED_PRECHECK_RUNS_PER_AUTOMATION)
    expect(skipped.map((run) => run.id)).toContain('skip-49')
  })
})
