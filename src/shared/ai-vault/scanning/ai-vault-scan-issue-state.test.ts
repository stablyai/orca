import { describe, expect, it } from 'vitest'
import { aiVaultScanIssueText } from './ai-vault-scan-issue-copy'
import { aiVaultScanNoticeIssues } from './ai-vault-scan-issue-state'

describe('aiVaultScanNoticeIssues', () => {
  it('deduplicates identical notices across agents while preserving distinct hosts', () => {
    const unavailable = aiVaultScanIssueText('openCodeScannerUnavailable')
    const notices = aiVaultScanNoticeIssues({
      sessions: [{}],
      issues: [
        { agent: 'opencode', kind: 'scope', path: '/a/opencode.db', ...unavailable },
        { agent: 'opencode2', kind: 'scope', path: '/a/opencode-local.db', ...unavailable },
        {
          agent: 'opencode',
          kind: 'scope',
          path: '/remote/opencode.db',
          executionHostId: 'ssh:dev',
          ...unavailable
        }
      ]
    })

    expect(notices).toHaveLength(2)
    expect(notices.map((issue) => issue.executionHostId ?? 'local')).toEqual(['local', 'ssh:dev'])
  })

  it('omits duplicates of the blocking host issue from notices', () => {
    const notices = aiVaultScanNoticeIssues({
      sessions: [],
      issues: [
        { agent: 'claude', kind: 'host', path: '/a', message: 'Host unreachable' },
        { agent: 'codex', kind: 'host', path: '/b', message: 'Host unreachable' }
      ]
    })

    expect(notices).toEqual([])
  })
})
