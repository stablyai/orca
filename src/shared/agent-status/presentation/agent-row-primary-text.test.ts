import { describe, expect, it } from 'vitest'
import {
  ANTIGRAVITY_ORCHESTRATION_BYPASS_COMMANDS,
  antigravityOrchestrationSandboxBypassRule,
  windowsSandboxCliEscalationRule
} from '../../cli/windows-sandbox-cli-escalation'
import { buildWindowsDispatchBriefPointer } from '../../orchestration/workers/dispatch-brief-pointer'
import {
  compactDispatchPromptForStatus,
  getOrcaDispatchBriefPointerDispatchId
} from '../../orchestration/workers/orca-dispatch-status-prompt'
import { AGENT_STATUS_MAX_FIELD_LENGTH } from '../contracts/agent-status-field-normalization'
import type { AgentStatusOrchestrationContext } from '../contracts/agent-status-types'
import { generatedTabTitleForStatus } from './agent-generated-tab-title-rules'
import {
  getAgentRowGeneratedTitleText,
  getAgentRowPrimaryText,
  isOrcaDispatchPrompt,
  orchestrationLabelsMatchLiveDispatch
} from './agent-row-primary-text'

const normalizeSingleLine = (value: string, maxLength: number): string =>
  value.replace(/\s+/g, ' ').trim().slice(0, maxLength)

function makeOrchestration(
  overrides: Partial<AgentStatusOrchestrationContext> = {}
): AgentStatusOrchestrationContext {
  return {
    taskId: 'task_9f4b2c1d8e0a',
    dispatchId: 'ctx_7a1e3c9b4d2f',
    dispatchStatus: 'dispatched',
    taskTitle: 'Fix Windows worker delivery',
    displayName: undefined,
    ...overrides
  }
}

describe('sidebar and tab labels for brief-pointer prompts and legacy saved prompts', () => {
  it('recognizes brief-pointer prompts (orca and orca-dev) and matches on dispatchId', () => {
    for (const cli of ['orca', 'orca-dev'] as const) {
      const pointer = buildWindowsDispatchBriefPointer('ctx_7a1e3c9b4d2f', cli)
      expect(getOrcaDispatchBriefPointerDispatchId(pointer)).toBe('ctx_7a1e3c9b4d2f')
      expect(isOrcaDispatchPrompt(pointer)).toBe(true)

      const matching = { prompt: pointer, orchestration: makeOrchestration() }
      expect(orchestrationLabelsMatchLiveDispatch(matching)).toBe(true)
      expect(getAgentRowPrimaryText(matching)).toBe('Fix Windows worker delivery')
      expect(getAgentRowGeneratedTitleText(matching)).toBe('Fix Windows worker delivery')
      expect(generatedTabTitleForStatus(matching, { generatedTitle: 'Old worker title' })).toEqual({
        title: 'Fix Windows worker delivery',
        replaceExisting: true
      })

      // displayName takes precedence over taskTitle when set.
      const withDisplayName = {
        prompt: pointer,
        orchestration: makeOrchestration({ displayName: 'Windows Delivery Worker' })
      }
      expect(getAgentRowPrimaryText(withDisplayName)).toBe('Windows Delivery Worker')

      // Mismatched dispatchId must not display stale labels or leak raw command text.
      const mismatched = {
        prompt: pointer,
        orchestration: makeOrchestration({
          dispatchId: 'ctx_stale_old',
          taskTitle: 'Old Completed Task'
        })
      }
      expect(orchestrationLabelsMatchLiveDispatch(mismatched)).toBe(false)
      expect(getAgentRowPrimaryText(mismatched)).toBe('')
      expect(generatedTabTitleForStatus(mismatched, {})).toBeNull()

      // Missing orchestration context matches main's behavior and does not leak raw pointer boilerplate.
      const noOrchestration = { prompt: pointer, orchestration: undefined }
      expect(orchestrationLabelsMatchLiveDispatch(noOrchestration)).toBe(false)
      expect(getAgentRowPrimaryText(noOrchestration)).toBe('')
    }

    // Ordinary prompts that merely quote the brief command must not be treated as dispatch pointers.
    const quoted = 'Explain "orca orchestration brief --dispatch ctx_7a1e3c9b4d2f"; do not run it.'
    expect(getOrcaDispatchBriefPointerDispatchId(quoted)).toBeNull()
    expect(isOrcaDispatchPrompt(quoted)).toBe(false)
    expect(getAgentRowPrimaryText({ prompt: quoted, orchestration: makeOrchestration() })).toBe(
      quoted
    )
  })

  it('matches hinted pointers only when callers pass allowed trailing hints, leaves presentation raw without hints, and rejects spoofed trailing text', () => {
    for (const cli of ['orca', 'orca-dev', 'orca-ide'] as const) {
      const base = buildWindowsDispatchBriefPointer('ctx_7a1e3c9b4d2f', cli)
      const codexHint = windowsSandboxCliEscalationRule(cli, 'worker_done')
      const agyHint = antigravityOrchestrationSandboxBypassRule(cli, [
        'brief',
        ...ANTIGRAVITY_ORCHESTRATION_BYPASS_COMMANDS
      ])
      const allowedHints = [codexHint, agyHint]
      for (const [hint, pointer] of [
        [codexHint, `${base} ${codexHint}`],
        [codexHint, `${base} ${codexHint.replaceAll('`', '')}`],
        [agyHint, `${base} ${agyHint}`],
        [agyHint, `${base} ${agyHint.replaceAll('`', '')}`]
      ] as const) {
        // Main-process callers passing the exact hint or hint set recognize the dispatch ID.
        expect(getOrcaDispatchBriefPointerDispatchId(pointer, [hint])).toBe('ctx_7a1e3c9b4d2f')
        expect(getOrcaDispatchBriefPointerDispatchId(pointer, allowedHints)).toBe(
          'ctx_7a1e3c9b4d2f'
        )
        const wrapped = `${'<pasted_content id="1"> '.repeat(6)}${pointer}</pasted_content>`
        expect(getOrcaDispatchBriefPointerDispatchId(wrapped, allowedHints)).toBe(
          'ctx_7a1e3c9b4d2f'
        )

        // Renderer/mobile presentation callers pass no hints, so hinted pointers stay raw.
        expect(getOrcaDispatchBriefPointerDispatchId(pointer)).toBeNull()
        expect(isOrcaDispatchPrompt(pointer)).toBe(false)
        expect(
          getAgentRowPrimaryText({ prompt: pointer, orchestration: makeOrchestration() })
        ).toBe(pointer)
        expect(
          compactDispatchPromptForStatus(
            pointer,
            AGENT_STATUS_MAX_FIELD_LENGTH,
            normalizeSingleLine
          )
        ).toBeNull()
      }
    }

    const basePointer = buildWindowsDispatchBriefPointer('ctx_7a1e3c9b4d2f', 'orca')
    const validCodexHint = windowsSandboxCliEscalationRule('orca', 'worker_done')
    const validAgyHint = antigravityOrchestrationSandboxBypassRule('orca', [
      'brief',
      ...ANTIGRAVITY_ORCHESTRATION_BYPASS_COMMANDS
    ])
    const allowedHints = [validCodexHint, validAgyHint]
    for (const rejected of [
      `${basePointer} Also refactor foo.ts.`,
      `${basePointer} On Windows, also refactor foo.ts with escalated permissions.`,
      `${basePointer} ${validCodexHint} Also refactor foo.ts.`,
      `${basePointer} ${validCodexHint}\nAlso refactor foo.ts.`,
      `${basePointer} ${validCodexHint}${' '.repeat(700)}Also refactor foo.ts.`,
      `${basePointer} Run only these \`orca orchestration\` commands (\`brief\`, \`worker-start\`) with the terminal sandbox bypassed (\`BypassSandbox: true\`); Antigravity's sandbox blocks Orca runtime access.`
    ]) {
      expect(getOrcaDispatchBriefPointerDispatchId(rejected)).toBeNull()
      expect(getOrcaDispatchBriefPointerDispatchId(rejected, allowedHints)).toBeNull()
      expect(isOrcaDispatchPrompt(rejected)).toBe(false)
      expect(getAgentRowPrimaryText({ prompt: rejected, orchestration: makeOrchestration() })).toBe(
        rejected
      )
    }
  })

  it('preserves --dispatch <id> when compacting pointer prompts wrapped in pasted_content tags', () => {
    const pointer = buildWindowsDispatchBriefPointer('ctx_7a1e3c9b4d2f', 'orca')
    const wrapped = `${'<pasted_content id="1"> '.repeat(6)}${pointer}</pasted_content>`
    const compacted = compactDispatchPromptForStatus(
      wrapped,
      AGENT_STATUS_MAX_FIELD_LENGTH,
      normalizeSingleLine
    )
    expect(compacted).not.toBeNull()
    expect(compacted!.length).toBeLessThanOrEqual(AGENT_STATUS_MAX_FIELD_LENGTH)
    expect(getOrcaDispatchBriefPointerDispatchId(compacted!)).toBe('ctx_7a1e3c9b4d2f')
    expect(getAgentRowPrimaryText({ prompt: compacted!, orchestration: makeOrchestration() })).toBe(
      'Fix Windows worker delivery'
    )
  })

  it('keeps old saved multiline preambles and compacted legacy previews rendering identically', () => {
    const legacyMultiline = [
      'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.',
      'Your coordinator receives mail you send with no recipient.',
      'Your task ID is: task_legacy_42',
      '',
      '=== TASK ===',
      'Audit legacy sidebar title compatibility'
    ].join('\n')

    const legacyCompacted = compactDispatchPromptForStatus(
      legacyMultiline,
      AGENT_STATUS_MAX_FIELD_LENGTH,
      normalizeSingleLine
    )
    expect(legacyCompacted).toBe(
      'You are working inside Orca, a multi-agent IDE. Your task ID is: task_legacy_42 === TASK === Audit legacy sidebar title compatibility'
    )

    for (const savedPrompt of [legacyMultiline, legacyCompacted!]) {
      const matchingLegacy = {
        prompt: savedPrompt,
        orchestration: makeOrchestration({
          taskId: 'task_legacy_42',
          dispatchId: 'ctx_legacy_42',
          taskTitle: 'Legacy Task Title'
        })
      }
      expect(isOrcaDispatchPrompt(savedPrompt)).toBe(true)
      expect(orchestrationLabelsMatchLiveDispatch(matchingLegacy)).toBe(true)
      expect(getAgentRowPrimaryText(matchingLegacy)).toBe('Legacy Task Title')

      // Fallback to === TASK === body when orchestration context is absent (e.g. archived/old saved row).
      expect(getAgentRowPrimaryText({ prompt: savedPrompt, orchestration: undefined })).toBe(
        'Audit legacy sidebar title compatibility'
      )
    }

    // A later ordinary user prompt still retires sticky completed orchestration labels.
    const followUpUserPrompt = {
      prompt: 'fix the sidebar padding',
      orchestration: makeOrchestration({ dispatchStatus: 'completed' })
    }
    expect(isOrcaDispatchPrompt(followUpUserPrompt.prompt)).toBe(false)
    expect(orchestrationLabelsMatchLiveDispatch(followUpUserPrompt)).toBe(false)
    expect(getAgentRowPrimaryText(followUpUserPrompt)).toBe('fix the sidebar padding')
  })
})
