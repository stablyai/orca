import { expect, it } from 'vitest'
import { ContinuationContextParams, Identifier } from './structured-agent-session-identifiers'
import { CreateSupportParams } from './structured-agent-session-core-params'
import { ModelCatalogParams } from './structured-agent-session-params'

const trailingPath = 'path:/tmp/orca-model-picker-trailing '
const cleanPath = 'path:/tmp/orca-model-picker-clean'
const trailingId = 'id:repo::/tmp/orca-model-picker-trailing '

it('accepts a trailing-space folder path on structured worktree selectors', () => {
  expect(ModelCatalogParams.safeParse({ agent: 'codex', worktree: trailingPath }).success).toBe(
    true
  )
  expect(
    CreateSupportParams.safeParse({ worktree: trailingPath, agent: 'antigravity' }).success
  ).toBe(true)
  expect(ModelCatalogParams.safeParse({ agent: 'codex', worktree: cleanPath }).success).toBe(true)
  expect(ModelCatalogParams.safeParse({ agent: 'codex', worktree: trailingId }).success).toBe(true)
  expect(
    ModelCatalogParams.safeParse({
      agent: 'codex',
      worktree: 'repo::/tmp/orca-model-picker-trailing ',
      waitForListing: true
    }).success
  ).toBe(true)
  expect(
    ModelCatalogParams.safeParse({
      agent: 'codex',
      worktree: 'repo::C:/tmp/orca-model-picker-trailing ',
      waitForListing: true
    }).success
  ).toBe(true)
  expect(
    ContinuationContextParams.safeParse({
      sessionId: 'sess_81515',
      workspaceId: 'repo::/tmp/orca-model-picker-trailing ',
      expectedCursor: { epoch: 'epoch-1', sequence: 0 }
    }).success
  ).toBe(true)
})

it('still rejects surrounding whitespace on ordinary identifiers and empty path selectors', () => {
  expect(Identifier('Invalid selected model').safeParse('gpt-6.3-astra ').success).toBe(false)
  expect(
    ModelCatalogParams.safeParse({ agent: 'codex', worktree: ' path:/tmp/orca-model-picker-clean' })
      .success
  ).toBe(false)
  expect(ModelCatalogParams.safeParse({ agent: 'codex', worktree: 'path: ' }).success).toBe(false)
  expect(ModelCatalogParams.safeParse({ agent: 'codex', worktree: 'id:wt-1 ' }).success).toBe(false)
  expect(ModelCatalogParams.safeParse({ agent: 'codex', worktree: 'id:repo:: ' }).success).toBe(
    false
  )
  expect(
    ModelCatalogParams.safeParse({ agent: 'codex', worktree: 'name:build::nightly ' }).success
  ).toBe(false)
  expect(
    ContinuationContextParams.safeParse({
      sessionId: 'sess_81515',
      workspaceId: 'repo:: ',
      expectedCursor: { epoch: 'epoch-1', sequence: 0 }
    }).success
  ).toBe(false)
})
