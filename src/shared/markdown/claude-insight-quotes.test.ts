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
    const quoted = '> ###### ★ Insight\n> - A'
    expect(quoteClaudeInsights('`★ Insight ──', true)).toBe('> ###### ★ Insight')
    expect(quoteClaudeInsights(`${OPEN}\n- A\n`, true)).toBe(quoted)
    expect(quoteClaudeInsights(`${OPEN}\n- A\n\`────`, true)).toBe(quoted)
  })

  it('only ever extends what it returned while a reply is arriving', () => {
    const insight = [OPEN, '- A', '', '- B', '```js', '`x`', '', '```', CLOSE]
    const reply = ['Done.', '', ...insight, 'Next.', ...insight, '`★ I` stays.'].join('\n')
    let previous = ''
    for (let end = 1; end <= reply.length; end++) {
      const shown = quoteClaudeInsights(reply.slice(0, end), true)
      expect(shown.startsWith(previous), JSON.stringify(reply.slice(0, end))).toBe(true)
      previous = shown
    }
    expect(previous).toBe(quoteClaudeInsights(reply, false))
  })

  it.each([
    '::orca-visual{file="latency.html" title="Latency"}',
    '::orca-webhook{hook="wh_0123456789abcdef"}',
    '> [!NOTE]',
    '>  [!warning]'
  ])('keeps %s at the top level, where it draws', (line) => {
    const reply = [OPEN, '- A', line, CLOSE].join('\n')
    expect(quoteClaudeInsights(reply, false)).toBe(reply)
    expect(quoteClaudeInsights(reply, true)).toBe(reply)
    const fenced = [OPEN, '```', line, '```', CLOSE].join('\n')
    expect(quoteClaudeInsights(fenced, false)).toContain(`> ${line}`)
  })

  it('leaves rules inside code fences as code', () => {
    const fenced = ['```markdown', OPEN, '- A', CLOSE, '```'].join('\n')
    expect(quoteClaudeInsights(fenced, false)).toBe(fenced)
    expect(quoteClaudeInsights([OPEN, '```', CLOSE, '```', CLOSE].join('\n'), false)).toBe(
      ['> ###### ★ Insight', '> ```', `> ${CLOSE}`, '> ```', ''].join('\n')
    )
  })
})
