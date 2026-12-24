import { describe, expect, it } from 'vitest'
import { quoteClaudeInsights } from './claude-insight-quotes'

const OPEN = '`★ Insight ─────────────────────────────────────`'
const CLOSE = '`─────────────────────────────────────────────────`'

describe('quoteClaudeInsights', () => {
  it('quotes each insight line for line and leaves the rest of the reply alone', () => {
    const reply = ['Done.', '', OPEN, '- A', '', '- B', CLOSE, 'Next.', OPEN, 'never closed']
    const quoted = ['Done.', '', '> ###### ★ Insight', '> - A', '> ', '> - B', '', 'Next.']
    const expected = [...quoted, OPEN, 'never closed'].join('\n')
    expect(quoteClaudeInsights(reply.join('\n'), false)).toBe(expected)
    expect(quoteClaudeInsights(reply.join('\r\n'), false)).toBe(expected)
  })

  it('quotes an insight that is still arriving and hides its half-written rules', () => {
    const quoted = '> ###### ★ Insight\n> - A\n> '
    expect(quoteClaudeInsights('`★ Insight ──', true)).toBe('> ###### ★ Insight')
    expect(quoteClaudeInsights(`${OPEN}\n- A\n`, true)).toBe(quoted)
    expect(quoteClaudeInsights(`${OPEN}\n- A\n\`────`, true)).toBe(quoted)
  })

  it('leaves rules inside code fences as code', () => {
    const fenced = ['```markdown', OPEN, '- A', CLOSE, '```'].join('\n')
    expect(quoteClaudeInsights(fenced, false)).toBe(fenced)
    expect(quoteClaudeInsights([OPEN, '```', CLOSE, '```', CLOSE].join('\n'), false)).toBe(
      ['> ###### ★ Insight', '> ```', `> ${CLOSE}`, '> ```', ''].join('\n')
    )
  })
})
