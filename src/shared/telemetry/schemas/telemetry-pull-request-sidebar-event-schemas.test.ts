import { describe, expect, it } from 'vitest'
import { eventSchemas } from '../telemetry-event-registry'
import {
  isPullRequestSidebarSampledInstallId,
  PULL_REQUEST_PAGE_ACTIONS,
  PULL_REQUEST_PAGE_ENTRIES,
  PULL_REQUEST_PAGE_PROVIDERS,
  PULL_REQUEST_PAGE_STATES,
  PULL_REQUEST_PAGE_SURFACES,
  PULL_REQUEST_PAGE_TABS,
  PULL_REQUEST_SIDEBAR_SAMPLE_RATE,
  pullRequestPageActionSchema,
  pullRequestPageOpenedSchema,
  pullRequestSidebarEventSchemas
} from './telemetry-pull-request-sidebar-event-schemas'

describe('pull request sidebar telemetry schemas', () => {
  it('registers only the two pull request page events in eventSchemas', () => {
    expect(Object.keys(pullRequestSidebarEventSchemas).sort()).toEqual([
      'pull_request_page_action',
      'pull_request_page_opened'
    ])
    expect(eventSchemas.pull_request_page_opened).toBe(pullRequestPageOpenedSchema)
    expect(eventSchemas.pull_request_page_action).toBe(pullRequestPageActionSchema)
    expect('pull_request_create_outcome' in pullRequestSidebarEventSchemas).toBe(false)
    expect(PULL_REQUEST_SIDEBAR_SAMPLE_RATE).toBe(0.1)
  })

  it('accepts all valid enum combinations for pull_request_page_opened and pull_request_page_action', () => {
    for (const surface of PULL_REQUEST_PAGE_SURFACES) {
      for (const provider of PULL_REQUEST_PAGE_PROVIDERS) {
        for (const tab of PULL_REQUEST_PAGE_TABS) {
          expect(
            pullRequestPageActionSchema.safeParse({
              surface,
              provider,
              tab,
              action: 'switch_tab'
            }).success
          ).toBe(true)
          for (const state of PULL_REQUEST_PAGE_STATES) {
            for (const entry of PULL_REQUEST_PAGE_ENTRIES) {
              expect(
                pullRequestPageOpenedSchema.safeParse({
                  surface,
                  provider,
                  tab,
                  state,
                  has_multiple_prs: surface === 'folder_sidebar',
                  entry
                }).success
              ).toBe(true)
            }
          }
        }
      }
    }
    expect(PULL_REQUEST_PAGE_ACTIONS).toHaveLength(29)
    for (const action of PULL_REQUEST_PAGE_ACTIONS) {
      expect(
        pullRequestPageActionSchema.safeParse({
          surface: 'sidebar',
          provider: 'github',
          tab: 'overview',
          action
        }).success
      ).toBe(true)
    }
  })

  it('rejects extra/PII fields, invalid enums, missing fields, and wrong types', () => {
    const validOpen = {
      surface: 'sidebar',
      provider: 'github',
      tab: 'overview',
      state: 'open',
      has_multiple_prs: false,
      entry: 'tab_click'
    }
    const validAction = {
      surface: 'sidebar',
      provider: 'github',
      tab: 'activity',
      action: 'post_comment'
    }
    const forbiddenExtras = [
      { pr_number: 123 },
      { title: 'Fix bug' },
      { repo: 'stablyai/orca' },
      { branch: 'feat/secret' },
      { username: 'octocat' },
      { comment: 'looks good' },
      { check_name: 'ci/build' },
      { file_path: 'src/index.ts' },
      { url: 'https://github.com/stablyai/orca/pull/1' },
      { error: 'stack trace' },
      { sample_rate: 0.1 }
    ]
    for (const extra of forbiddenExtras) {
      expect(pullRequestPageOpenedSchema.safeParse({ ...validOpen, ...extra }).success).toBe(false)
      expect(pullRequestPageActionSchema.safeParse({ ...validAction, ...extra }).success).toBe(
        false
      )
    }
    const invalidOpens = [
      { ...validOpen, surface: 'checks' },
      { ...validOpen, has_multiple_prs: 'yes' },
      { surface: 'sidebar', provider: 'github', tab: 'overview', state: 'open', entry: 'tab_click' }
    ]
    const invalidActions = [
      { ...validAction, provider: 'none' },
      { ...validAction, action: 'unknown_action' },
      { surface: 'sidebar', provider: 'github', action: 'merge' }
    ]
    for (const payload of invalidOpens) {
      expect(pullRequestPageOpenedSchema.safeParse(payload).success).toBe(false)
    }
    for (const payload of invalidActions) {
      expect(pullRequestPageActionSchema.safeParse(payload).success).toBe(false)
    }
  })

  it('samples ~10% of install IDs deterministically and rejects missing IDs', () => {
    for (const missing of ['', null, undefined, 12345]) {
      expect(isPullRequestSidebarSampledInstallId(missing)).toBe(false)
    }
    let sampled = 0
    for (let i = 0; i < 2_000; i += 1) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
      const first = isPullRequestSidebarSampledInstallId(id)
      expect(isPullRequestSidebarSampledInstallId(id)).toBe(first)
      if (first) {
        sampled += 1
      }
    }
    expect(sampled).toBeGreaterThanOrEqual(140)
    expect(sampled).toBeLessThanOrEqual(260)
  })
})
