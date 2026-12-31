import { describe, expect, it } from 'vitest'
import { englishTranslate } from '../../i18n/english-translate'
import { botRowLineText } from './bot-row-line'

const waitLine = (label: string, by?: number) =>
  botRowLineText(
    { kind: 'wait', wait: by === undefined ? { label } : { label, by }, more: 0 },
    englishTranslate,
    () => '5 PM'
  )

describe('botRowLineText wait formatting', () => {
  it('strips a redundant leading wait prefix from wait labels', () => {
    expect(waitLine('Wait for PR #56828 merge (Item 1186)')).toBe(
      'Waiting for PR #56828 merge (Item 1186)'
    )
    expect(waitLine('Wait for PR #56828 merge (Item 1186)', 1_000)).toBe(
      'Waiting for PR #56828 merge (Item 1186) · until 5 PM'
    )
    expect(waitLine('Waiting for CI')).toBe('Waiting for CI')
    expect(waitLine('Wait on deploy')).toBe('Waiting for deploy')
    expect(waitLine('Waiting on review')).toBe('Waiting for review')
    expect(waitLine('wait for: PR #56828')).toBe('Waiting for PR #56828')
    expect(waitLine('Waiting on — deploy')).toBe('Waiting for deploy')
  })

  it('keeps non-prefix labels and avoids stripping to empty', () => {
    expect(waitLine('PR #56828')).toBe('Waiting for PR #56828')
    expect(waitLine('Wait for ')).toBe('Waiting for Wait for')
    expect(waitLine('Wait for: ')).toBe('Waiting for Wait for:')
    expect(waitLine('Wait on-call')).toBe('Waiting for Wait on-call')
    expect(waitLine('Wait forrest')).toBe('Waiting for Wait forrest')
  })

  it('keeps localized templates clean when stripping an English wait prefix', () => {
    const jaTranslate = (_key: string, _fallback: string, values?: Record<string, unknown>) =>
      `${String(values?.label ?? '')} を待機中`
    const deTranslate = (_key: string, _fallback: string, values?: Record<string, unknown>) =>
      `Wartet auf ${String(values?.label ?? '')}`

    expect(
      botRowLineText(
        { kind: 'wait', wait: { label: 'Wait for PR #56828 merge (Item 1186)' }, more: 0 },
        jaTranslate,
        () => '17:00'
      )
    ).toBe('PR #56828 merge (Item 1186) を待機中')

    expect(
      botRowLineText(
        { kind: 'wait', wait: { label: 'Waiting on review' }, more: 0 },
        deTranslate,
        () => '17:00'
      )
    ).toBe('Wartet auf review')
  })
})
