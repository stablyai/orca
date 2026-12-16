import { describe, expect, it } from 'vitest'
import { EVENT_ONLY_SCHEDULE } from '../automation-event-triggers'
import { AutomationBotTarget as AutomationBotTargetSchema } from '../rpc-contract/automation-bot-params'
import type { AutomationBotTarget } from './automation-definition'
import { isSameBotTarget } from './bot-automation-target-edit'
import {
  botTargetForUpdate,
  formatBotAutomationPermissionSummary,
  formatUnknownPermissionValue,
  hasProtectedBotPermission,
  isEligibleForBotPermissionOverride,
  mergeBotTargetPermission,
  normalizeBotRunsIn,
  resolveBotAutomationPermission
} from './bot-automation-permission'

const SCHEDULED_AT = Date.UTC(2030, 0, 1, 9, 0)
const BASE_TARGET: AutomationBotTarget = { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' }

describe('bot-automation-permission', () => {
  it('allows overrides only on scheduled new-conversation bot automations without events or once', () => {
    expect(normalizeBotRunsIn(undefined)).toBe('new')
    expect(normalizeBotRunsIn('chat')).toBe('chat')
    expect(isEligibleForBotPermissionOverride({ dtstart: SCHEDULED_AT, bot: BASE_TARGET })).toBe(
      true
    )
    const missingRunsIn: Parameters<typeof isEligibleForBotPermissionOverride>[0] = {
      dtstart: SCHEDULED_AT,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Tests normalization of legacy records missing runsIn.
      bot: { runsIn: undefined as unknown as 'new' }
    }
    expect(isEligibleForBotPermissionOverride(missingRunsIn)).toBe(true)
    expect(
      isEligibleForBotPermissionOverride({
        dtstart: EVENT_ONLY_SCHEDULE.dtstart,
        bot: BASE_TARGET
      })
    ).toBe(false)
    expect(
      isEligibleForBotPermissionOverride({
        dtstart: SCHEDULED_AT,
        bot: BASE_TARGET,
        on: [{ id: 't1', source: 'slack', event: 'message' }]
      })
    ).toBe(false)
    expect(
      isEligibleForBotPermissionOverride({
        dtstart: SCHEDULED_AT,
        bot: BASE_TARGET,
        once: { by: SCHEDULED_AT + 1000 }
      })
    ).toBe(false)
    expect(
      isEligibleForBotPermissionOverride({
        dtstart: SCHEDULED_AT,
        bot: { ...BASE_TARGET, runsIn: 'chat' }
      })
    ).toBe(false)
    for (const unknownRunsIn of ['', 'legacy', null]) {
      expect(
        isEligibleForBotPermissionOverride({
          dtstart: SCHEDULED_AT,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Tests explicit unknown runsIn values rejected as ineligible.
          bot: { ...BASE_TARGET, runsIn: unknownRunsIn as unknown as 'new' }
        })
      ).toBe(false)
    }
    expect(isEligibleForBotPermissionOverride({ dtstart: SCHEDULED_AT })).toBe(false)
  })

  it('resolves inherited, override, invalid, and blocked states across agent matrix and exotic values', () => {
    const baseBot = { agent: 'antigravity' as const, permissionMode: 'ask' as const }
    expect(
      resolveBotAutomationPermission({ dtstart: SCHEDULED_AT, bot: BASE_TARGET }, baseBot)
    ).toEqual({ kind: 'inherited', effectiveMode: 'ask', agent: 'antigravity' })

    expect(
      resolveBotAutomationPermission(
        { dtstart: SCHEDULED_AT, bot: { ...BASE_TARGET, permissionMode: 'full-access' } },
        baseBot
      )
    ).toEqual({
      kind: 'override',
      requestedMode: 'full-access',
      effectiveMode: 'full-access',
      downgradedFrom: null,
      agent: 'antigravity'
    })

    // Codex lacks accept-edits: safely downgrades to ask, never elevates.
    expect(
      resolveBotAutomationPermission(
        { dtstart: SCHEDULED_AT, bot: { ...BASE_TARGET, permissionMode: 'accept-edits' } },
        { agent: 'codex', permissionMode: 'full-access' }
      )
    ).toEqual({
      kind: 'override',
      requestedMode: 'accept-edits',
      effectiveMode: 'ask',
      downgradedFrom: 'accept-edits',
      agent: 'codex'
    })

    // 'own' and exotic objects like { toString: null } are rejected before agent-chat-permission-support.
    const exotic: unknown = { toString: null }
    expect(formatUnknownPermissionValue(exotic)).toBe('{"toString":null}')
    expect(
      resolveBotAutomationPermission(
        { dtstart: SCHEDULED_AT, bot: { ...BASE_TARGET, permissionMode: 'own' } },
        { agent: 'claude', permissionMode: 'full-access' }
      )
    ).toMatchObject({ kind: 'invalid', displayValue: 'own', effectiveMode: 'ask', agent: 'claude' })
    expect(
      resolveBotAutomationPermission(
        { dtstart: SCHEDULED_AT, bot: { ...BASE_TARGET, permissionMode: exotic } },
        { agent: 'claude', permissionMode: 'full-access' }
      )
    ).toMatchObject({ kind: 'invalid', displayValue: '{"toString":null}', effectiveMode: 'ask' })

    // No-approval agents (pi/aug) block restrictive overrides and invalid values, allow full-access.
    expect(
      resolveBotAutomationPermission(
        { dtstart: SCHEDULED_AT, bot: { ...BASE_TARGET, permissionMode: 'ask' } },
        { agent: 'pi' }
      )
    ).toEqual({ kind: 'blocked', reason: 'no-approval-agent', agent: 'pi', requestedMode: 'ask' })
    expect(
      resolveBotAutomationPermission(
        { dtstart: SCHEDULED_AT, bot: { ...BASE_TARGET, permissionMode: null } },
        { agent: 'aug' }
      )
    ).toEqual({
      kind: 'blocked',
      reason: 'invalid-no-approval-agent',
      agent: 'aug',
      displayValue: 'null'
    })
    expect(
      resolveBotAutomationPermission(
        { dtstart: SCHEDULED_AT, bot: { ...BASE_TARGET, permissionMode: 'full-access' } },
        { agent: 'pi' }
      )
    ).toEqual({
      kind: 'override',
      requestedMode: 'full-access',
      effectiveMode: 'full-access',
      downgradedFrom: null,
      agent: 'pi'
    })
    expect(
      resolveBotAutomationPermission(
        {
          dtstart: SCHEDULED_AT,
          bot: { ...BASE_TARGET, runsIn: 'chat', permissionMode: 'full-access' }
        },
        baseBot
      )
    ).toEqual({
      kind: 'blocked',
      reason: 'ineligible',
      agent: 'antigravity',
      requestedMode: 'full-access'
    })
  })

  it('merges omitted, explicit null, internal rewrite null, bot switches, and detects permission-only edits', () => {
    const storedNull: AutomationBotTarget = { ...BASE_TARGET, permissionMode: null }
    expect(hasProtectedBotPermission(storedNull)).toBe(true)

    // Omitted preserves stored value (including malformed null); internal null does not clear.
    expect(
      mergeBotTargetPermission(storedNull, BASE_TARGET, { allowClear: false }).permissionMode
    ).toBeNull()
    expect(
      mergeBotTargetPermission(
        storedNull,
        { ...BASE_TARGET, permissionMode: null },
        { allowClear: false }
      ).permissionMode
    ).toBeNull()

    // Authorized owner explicit null clears the key.
    const cleared = mergeBotTargetPermission(
      storedNull,
      { ...BASE_TARGET, permissionMode: null },
      { allowClear: true }
    )
    expect(Object.hasOwn(cleared, 'permissionMode')).toBe(false)

    // Switching bots always drops authorization, even if incoming still carries an override.
    const switched = mergeBotTargetPermission(
      { ...BASE_TARGET, permissionMode: 'full-access' },
      { ...BASE_TARGET, botId: 'bot-2', permissionMode: 'full-access' },
      { allowClear: false }
    )
    expect(Object.hasOwn(switched, 'permissionMode')).toBe(false)

    // Omitted runsIn normalizes to 'new' on clear patches and matches 'new' in edit comparison, without coercing unknown values.
    const rawMissingSaved: unknown = {
      botId: 'bot-1',
      resultsTo: 'chat',
      permissionMode: 'ask'
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Simulates legacy persisted target with omitted runsIn.
    const missingRunsInSaved = rawMissingSaved as AutomationBotTarget
    const rawMissingNext: unknown = { botId: 'bot-1', resultsTo: 'chat' }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Simulates cleared target built from legacy record missing runsIn.
    const missingRunsInNext = rawMissingNext as AutomationBotTarget
    expect(isSameBotTarget(missingRunsInSaved, { ...BASE_TARGET, permissionMode: 'ask' })).toBe(
      true
    )
    const rawNullRunsIn: unknown = {
      botId: 'bot-1',
      runsIn: null,
      resultsTo: 'chat',
      permissionMode: 'ask'
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Simulates corrupted stored target with explicit runsIn: null.
    const nullRunsInSaved = rawNullRunsIn as AutomationBotTarget
    expect(isSameBotTarget(nullRunsInSaved, { ...BASE_TARGET, permissionMode: 'ask' })).toBe(false)
    expect(
      resolveBotAutomationPermission(
        { dtstart: SCHEDULED_AT, bot: nullRunsInSaved },
        { agent: 'antigravity', permissionMode: 'ask' }
      )
    ).toMatchObject({ kind: 'blocked', reason: 'ineligible' })
    const clearedFromMissing = botTargetForUpdate(missingRunsInSaved, missingRunsInNext)
    expect(clearedFromMissing).toEqual({ ...BASE_TARGET, permissionMode: null })
    expect(AutomationBotTargetSchema.safeParse(clearedFromMissing).success).toBe(true)

    // CLI summary shares runtime agentSetup resolution, including omitted runsIn with agentSetup: pi on an agy bot.
    for (const runsIn of ['new', undefined] as const) {
      expect(
        formatBotAutomationPermissionSummary({
          agentId: 'antigravity',
          dtstart: SCHEDULED_AT,
          bot: {
            botId: 'bot-1',
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Tests both explicit 'new' and omitted runsIn.
            runsIn: runsIn as unknown as 'new',
            resultsTo: 'chat',
            agentSetup: { agent: 'pi' },
            permissionMode: 'ask'
          }
        })
      ).toBe('permissions: blocked (ask — pi asks no approvals; clear in Orca app)')
    }

    // Shared edit diffing recognizes permission-only edits and builds explicit null clears.
    const withFull: AutomationBotTarget = { ...BASE_TARGET, permissionMode: 'full-access' }
    expect(isSameBotTarget(BASE_TARGET, withFull)).toBe(false)
    expect(isSameBotTarget(withFull, { ...BASE_TARGET, permissionMode: 'full-access' })).toBe(true)
    expect(botTargetForUpdate(withFull, BASE_TARGET)).toEqual({
      ...BASE_TARGET,
      permissionMode: null
    })
    expect(botTargetForUpdate(storedNull, BASE_TARGET)).toEqual({
      ...BASE_TARGET,
      permissionMode: null
    })
    expect(Object.hasOwn(botTargetForUpdate(storedNull, storedNull), 'permissionMode')).toBe(false)
  })
})
