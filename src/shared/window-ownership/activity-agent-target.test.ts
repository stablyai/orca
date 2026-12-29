import { describe, expect, it } from 'vitest'
import { parseActivityAgentTarget } from './activity-agent-target'

const valid = { worktreeId: 'repo::/w', executionHostId: 'local', tabId: 't1', paneKey: 't1:1' }

describe('parseActivityAgentTarget', () => {
  it('keeps only the four validated fields of a well-formed target', () => {
    expect(parseActivityAgentTarget({ ...valid, extra: 'x' })).toEqual(valid)
    const longPath = { ...valid, worktreeId: `repo::/${'w'.repeat(8185)}` }
    expect(parseActivityAgentTarget(longPath)).toEqual(longPath)
  })

  it('refuses anything a renderer could send that is not a bounded target', () => {
    for (const raw of [
      null,
      'repo::/w',
      [valid],
      { ...valid, tabId: '' },
      { ...valid, paneKey: 'p'.repeat(513) },
      { ...valid, worktreeId: 'w'.repeat(8193) },
      { ...valid, worktreeId: 7 },
      { ...valid, executionHostId: 'not a host' }
    ]) {
      expect(parseActivityAgentTarget(raw)).toBeNull()
    }
  })
})
