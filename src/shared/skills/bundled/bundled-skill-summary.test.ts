import { describe, expect, it } from 'vitest'
import type { BundledSkillOpOutcome } from './bundled-skill-plan'
import { summarizeBundledSkillOutcomes } from './bundled-skill-summary'

const shared = '/fixture-home/.agents/skills/orca-cli'
const agent = '/fixture-home/.claude/skills/orca-cli'
const backup = '/fixture-home/.agents/.orca-skill-backups/orca-cli-backup'
const replaced: BundledSkillOpOutcome = { path: shared, kind: 'replace', status: 'done' }
const linked: BundledSkillOpOutcome = { path: agent, kind: 'link', status: 'done' }
const restored: BundledSkillOpOutcome = { path: shared, kind: 'restore', status: 'done' }

function summarize(...ops: BundledSkillOpOutcome[]) {
  return summarizeBundledSkillOutcomes({
    scope: 'global',
    skills: [{ name: 'orca-cli', status: 'ran', ops }]
  })
}

describe('summarizeBundledSkillOutcomes changedCount', () => {
  it('counts a shared write when a dependent link fails', () => {
    expect(
      summarize({ path: shared, kind: 'write', status: 'done' }, { ...linked, status: 'failed' })
    ).toMatchObject({
      changedCount: 1,
      ok: false,
      exitCode: 1,
      skills: [{ text: 'Needs attention' }]
    })
  })

  it('counts each publishing skill once regardless of the number of locations', () => {
    expect(summarize(replaced, linked)).toMatchObject({
      changedCount: 1,
      ok: true,
      exitCode: 0
    })
    expect(
      summarizeBundledSkillOutcomes({
        scope: 'global',
        skills: [
          { name: 'orca-cli', status: 'ran', ops: [replaced, linked] },
          {
            name: 'orca-linear',
            status: 'ran',
            ops: [
              { path: '/fixture-home/.agents/skills/orca-linear', kind: 'link', status: 'done' }
            ]
          }
        ]
      })
    ).toMatchObject({ changedCount: 2, ok: true, exitCode: 0 })
  })

  it.each(['failed', 'changed'] as const)(
    'counts publication before a later %s outcome',
    (status) => {
      expect(summarize({ ...replaced, status, contentApplied: true })).toMatchObject({
        changedCount: 1,
        ok: false,
        exitCode: 1,
        skills: [{ text: 'Needs attention' }]
      })
    }
  )

  it('preserves repair attention with or without an independent publication', () => {
    const repair = { ok: true, exitCode: 0, skills: [{ text: 'Needs attention' }] }
    expect(summarize(restored)).toMatchObject({ ...repair, changedCount: 0 })
    expect(summarize(restored, { path: agent, kind: 'update', status: 'done' })).toMatchObject({
      ...repair,
      changedCount: 1
    })
  })

  it('excludes a backup-only keep, failed replacement and its skipped dependent', () => {
    expect(
      summarize({ path: shared, kind: 'keep', status: 'done', backupPath: backup })
    ).toMatchObject({ changedCount: 0, ok: true, exitCode: 0, skills: [{ text: 'No change' }] })
    expect(
      summarize(
        { ...replaced, status: 'failed', backupPath: backup },
        { ...linked, status: 'skipped' }
      )
    ).toMatchObject({
      changedCount: 0,
      ok: false,
      exitCode: 1,
      skills: [{ text: 'Needs attention' }]
    })
  })

  it('excludes a failed keep whose current copy was rechecked', () => {
    expect(
      summarize({
        path: shared,
        kind: 'keep',
        status: 'failed',
        currentConfirmed: true,
        backupRefusal: { path: `${shared}.old`, source: 'leftover' }
      })
    ).toMatchObject({ changedCount: 0, ok: false, exitCode: 1 })
  })

  it.each(['changed', 'busy'] as const)('keeps zero for an unrun %s skill', (status) => {
    expect(
      summarizeBundledSkillOutcomes({
        scope: 'global',
        skills: [{ name: 'orca-cli', status, ops: [] }]
      })
    ).toMatchObject({
      changedCount: 0,
      ok: false,
      exitCode: 1,
      skills: [{ text: 'Needs attention' }]
    })
  })
})
