import { expect, it } from 'vitest'
import { automationRunVisibleProviderDetail } from './automation-run-content'

const banner = 'Codex did not complete this run. Open the chat and try again.'

function visible(providerDetail: string, output?: string): string | null {
  return automationRunVisibleProviderDetail(
    {
      providerDetail,
      outputSnapshot: output === undefined ? null : { content: output },
      precheckResult: null
    },
    banner
  )
}

it('shows a provider detail once: never behind a doubled "Error:", nor when Output already says it', () => {
  expect(visible('Error: Error: Selected model is at capacity.')).toBe(
    'Selected model is at capacity.'
  )
  expect(visible('Error:')).toBeNull()
  expect(
    visible('API Error: 529 overloaded', 'Working...\nAPI Error: 529\n  overloaded.')
  ).toBeNull()
  expect(visible('Failed reading [redacted-path]', 'Failed reading /Users/ada/notes.md')).toBeNull()
  expect(visible(`${'x'.repeat(512)}...`, 'x'.repeat(900))).toBeNull()
  expect(visible('Selected model is at capacity.', 'No output.')).toBe(
    'Selected model is at capacity.'
  )
  expect(
    visible('Selected model is at capacity.', 'Working...\n<!-- Selected model is at capacity. -->')
  ).toBe('Selected model is at capacity.')
  expect(
    visible(
      'Selected model is at capacity.',
      'Working...\n<!--\nSelected model\nis at capacity.\n-->'
    )
  ).toBe('Selected model is at capacity.')
})

it('does not suppress providerDetail when it only appears inside an unterminated HTML comment', () => {
  expect(
    visible('Selected model is at capacity.', 'Working...\n<!-- Selected model is at capacity.')
  ).toBe('Selected model is at capacity.')
})

it('compares provider detail only against the Output source that getAutomationRunContent displays', () => {
  expect(
    automationRunVisibleProviderDetail(
      {
        providerDetail: 'Selected model is at capacity.',
        outputSnapshot: { content: 'Working...' },
        precheckResult: { stdout: 'Selected model is at capacity.', stderr: '' }
      },
      banner
    )
  ).toBe('Selected model is at capacity.')

  expect(
    automationRunVisibleProviderDetail(
      {
        providerDetail: 'Selected model is at capacity.',
        outputSnapshot: null,
        precheckResult: { stdout: 'Selected model is at capacity.', stderr: '' }
      },
      banner
    )
  ).toBeNull()
})
