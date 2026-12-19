import { describe, expect, it } from 'vitest'
import { eventSchemas } from '../telemetry-event-registry'
import {
  pullRequestPageActionSchema,
  pullRequestPageOpenedSchema
} from './telemetry-pull-request-sidebar-event-schemas'

describe('pull request sidebar telemetry schemas', () => {
  it('registers both events in eventSchemas', () => {
    expect(eventSchemas.pull_request_page_opened).toBe(pullRequestPageOpenedSchema)
    expect(eventSchemas.pull_request_page_action).toBe(pullRequestPageActionSchema)
  })

  it('accepts valid pull_request_page_opened payloads across surfaces, sources, and providers', () => {
    const surfaces = ['sidebar', 'editor_tab', 'folder_sidebar'] as const
    const sources = [
      'activity_bar',
      'shortcut',
      'source_control_link',
      'pr_created',
      'cmd_j'
    ] as const
    const providers = ['github', 'gitlab', 'other', 'none'] as const

    for (const surface of surfaces) {
      for (const source of sources) {
        for (const provider of providers) {
          expect(
            pullRequestPageOpenedSchema.safeParse({
              surface,
              source,
              has_review: provider !== 'none',
              provider
            }).success
          ).toBe(true)
        }
      }
    }
  })

  it('accepts valid pull_request_page_action payloads with and without optional placement/detail', () => {
    const base = {
      surface: 'sidebar' as const,
      provider: 'github' as const,
      action: 'merge' as const
    }
    expect(pullRequestPageActionSchema.safeParse(base).success).toBe(true)
    expect(
      pullRequestPageActionSchema.safeParse({
        ...base,
        placement: 'header',
        detail: 'squash'
      }).success
    ).toBe(true)
    expect(
      pullRequestPageActionSchema.safeParse({
        surface: 'editor_tab',
        provider: 'gitlab',
        action: 'activity_filter_changed',
        placement: 'activity',
        detail: 'agents'
      }).success
    ).toBe(true)
    expect(
      pullRequestPageActionSchema.safeParse({
        surface: 'folder_sidebar',
        provider: 'other',
        action: 'create_review',
        placement: 'empty_state',
        detail: 'draft'
      }).success
    ).toBe(true)
  })

  it('rejects extra or PII fields strictly on both schemas', () => {
    const openPayload = {
      surface: 'sidebar',
      source: 'activity_bar',
      has_review: true,
      provider: 'github'
    }
    const actionPayload = {
      surface: 'sidebar',
      provider: 'github',
      action: 'post_comment',
      placement: 'activity'
    }

    const forbiddenExtras = [
      { pr_number: 123 },
      { title: 'Fix bug' },
      { repo: 'stablyai/orca' },
      { branch: 'feat/secret' },
      { username: 'octocat' },
      { comment: 'looks good' },
      { check_name: 'ci/build' },
      { url: 'https://github.com/stablyai/orca/pull/1' },
      { error: 'stack trace' }
    ]

    for (const extra of forbiddenExtras) {
      expect(pullRequestPageOpenedSchema.safeParse({ ...openPayload, ...extra }).success).toBe(
        false
      )
      expect(pullRequestPageActionSchema.safeParse({ ...actionPayload, ...extra }).success).toBe(
        false
      )
    }
  })

  it('rejects invalid enum values and wrong types', () => {
    expect(
      pullRequestPageOpenedSchema.safeParse({
        surface: 'checks',
        source: 'activity_bar',
        has_review: true,
        provider: 'github'
      }).success
    ).toBe(false)
    expect(
      pullRequestPageOpenedSchema.safeParse({
        surface: 'sidebar',
        source: 'activity_bar',
        has_review: 'yes',
        provider: 'github'
      }).success
    ).toBe(false)
    expect(
      pullRequestPageActionSchema.safeParse({
        surface: 'sidebar',
        provider: 'none',
        action: 'merge'
      }).success
    ).toBe(false)
    expect(
      pullRequestPageActionSchema.safeParse({
        surface: 'sidebar',
        provider: 'github',
        action: 'unknown_action'
      }).success
    ).toBe(false)
    expect(
      pullRequestPageActionSchema.safeParse({
        surface: 'sidebar',
        provider: 'github',
        action: 'merge',
        detail: 'fast_forward'
      }).success
    ).toBe(false)
  })
})
