import { expect, it } from 'vitest'
import { readRuntimeAiVaultSessionResumeResult } from './ai-vault-runtime-resume-result'
import {
  CodexSessionResumeOwnershipError,
  codexSessionResumeErrorOnHost,
  codexSessionResumeOwnershipFromError
} from '../../agent-session/lifecycle/codex-session-resume-ownership'

it('retains an ownership refusal and binds its owner to the addressed runtime, including error replies', () => {
  const reply = {
    useRealCodexHome: false,
    substituteCodexHome: '/account/home',
    ownership: {
      kind: 'blocked' as const,
      reason: 'unknown' as const,
      owner: { executionHostId: 'local', workspaceId: 'project', paneKey: 'tab:leaf' }
    }
  }
  const result = readRuntimeAiVaultSessionResumeResult(reply, 'runtime:paired-host')
  expect(result).toEqual({
    useRealCodexHome: false,
    substituteCodexHome: '/account/home',
    ownership: {
      kind: 'blocked',
      reason: 'unknown',
      owner: { executionHostId: 'runtime:paired-host', workspaceId: 'project', paneKey: 'tab:leaf' }
    }
  })
  expect(reply.ownership.owner.executionHostId).toBe('local')
  expect(
    codexSessionResumeOwnershipFromError(
      codexSessionResumeErrorOnHost(
        new CodexSessionResumeOwnershipError(reply.ownership).message,
        'runtime:paired-host'
      )
    )
  ).toEqual(result.ownership)
  expect(
    readRuntimeAiVaultSessionResumeResult(
      { useRealCodexHome: false, ownership: { kind: 'blocked', reason: 'external' } },
      'runtime:paired-host'
    ).ownership
  ).toEqual({ kind: 'blocked', reason: 'external' })
  expect(
    readRuntimeAiVaultSessionResumeResult({ useRealCodexHome: false }, 'runtime:paired-host')
  ).toEqual({ useRealCodexHome: false })
})

it('rejects malformed ownership instead of silently dropping the refusal', () => {
  expect(() =>
    readRuntimeAiVaultSessionResumeResult(
      { useRealCodexHome: false, ownership: { kind: 'blocked', reason: 'unrecognized' } },
      'runtime:paired-host'
    )
  ).toThrow('Invalid aiVault.prepareSessionResume response')
})
