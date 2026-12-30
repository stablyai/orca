import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import {
  AGENT_SESSION_GOAL_PLAN_BLOCKED_COPY,
  agentSessionGoalBlockedByPlanMode
} from './agent-session-goal-plan-block'

const plan = [{ id: 'interactionMode', kind: { type: 'select', currentValue: 'plan' } }]
const build = [{ id: 'interactionMode', kind: { type: 'select', currentValue: 'default' } }]

it('explains an active idle goal while Plan mode is selected', () => {
  expect(agentSessionGoalBlockedByPlanMode(plan, 'active', false)).toBe(true)
})

it('does not show the blocker while running, in Build mode, or for other goal states', () => {
  expect(agentSessionGoalBlockedByPlanMode(plan, 'active', true)).toBe(false)
  expect(agentSessionGoalBlockedByPlanMode(build, 'active', false)).toBe(false)
  expect(agentSessionGoalBlockedByPlanMode(plan, 'paused', false)).toBe(false)
  expect(
    agentSessionGoalBlockedByPlanMode(
      [{ id: 'interactionMode', settable: false, kind: { type: 'select', currentValue: 'plan' } }],
      'active',
      false
    )
  ).toBe(false)
})

it('does not promise the goal starts before the next turn', () => {
  expect(AGENT_SESSION_GOAL_PLAN_BLOCKED_COPY).toContain('on your next message')
  expect(AGENT_SESSION_GOAL_PLAN_BLOCKED_COPY).not.toContain('let this goal start')
})

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')

it('registers the shared copy file and uses the shared import alias in the banner', () => {
  const surfaces = read('../../../../config/scripts/localization/catalog-validation/localization-surfaces.mjs')
  expect(surfaces).toContain(
    "path.join('src', 'shared', 'agent-session', 'view', 'agent-session-goal-plan-block.ts')"
  )
  const banner = read(
    '../../../../src/renderer/src/components/native-chat/session/goals/NativeChatThreadGoalBanner.tsx'
  )
  expect(banner).toContain(
    "import { AGENT_SESSION_GOAL_PLAN_BLOCKED_COPY } from '#shared/agent-session/view/agent-session-goal-plan-block'"
  )
  const runtimeCatalog = JSON.parse(
    read('../../../../src/renderer/src/i18n/en-runtime-required.json')
  ) as { components: { 'native-chat': { goal: Record<string, string> } } }
  expect(runtimeCatalog.components['native-chat'].goal['plan-blocked']).toBe(
    AGENT_SESSION_GOAL_PLAN_BLOCKED_COPY
  )
})
