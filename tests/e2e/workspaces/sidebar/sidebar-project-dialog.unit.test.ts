import { afterEach, expect, it, vi } from 'vitest'
import { workspaceCreateButtonLabel } from './sidebar-project-dialog'

afterEach(() => {
  vi.unstubAllEnvs()
})

it('keeps exact English and Chinese workspace labels for the E2E locale', () => {
  expect(workspaceCreateButtonLabel('en-US')).toBe('New workspace')
  expect(workspaceCreateButtonLabel('zh-CN')).toBe('新工作区')
  expect(workspaceCreateButtonLabel('zh-Hant')).toBe('新工作区')
})
