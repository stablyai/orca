import { describe, expect, it } from 'vitest'
import { parseAskFromToolInput } from '../native-chat-ask'
import { parseInteractivePrompt } from '../native-chat-interactive-prompt'

// OMP 18.18.3+ `ask` takes one HTML form instead of `questions[]`.
const input = {
  i: 'Choosing how to ship',
  html: `<form>
  <p>Found two ways to ship this.</p>
  <ul><li>Rebase keeps history linear</li></ul>
  <fieldset>
    <legend>Which base?</legend>
    <label><input type="radio" name="base" value="main" checked> <code>main</code> &amp; tags</label>
    <label><input type="radio" name="base" value="next"> next</label>
  </fieldset>
  <p>Which checks should run?</p>
  <label><input type="checkbox" name="checks" value="lint"> Lint</label>
  <label><input type="checkbox" name="checks" value="test" checked> Tests</label>
  <label>Reviewer <select name="reviewer"><option>Ann<option selected>Bob</select></label>
  <label>Anything else? <textarea name="notes" required></textarea></label>
  <input type="hidden" name="run" value="42">
</form>`
}

describe('OMP ask form input', () => {
  it('reads each named control as the question OMP asks, from live status and transcript alike', () => {
    const prompt = {
      questions: [
        {
          question: 'Which base?',
          multiSelect: false,
          options: [{ label: 'main & tags', recommended: true }, { label: 'next' }]
        },
        {
          question: 'Which checks should run?',
          multiSelect: true,
          options: [{ label: 'Lint' }, { label: 'Tests', recommended: true }]
        },
        {
          question: 'Reviewer',
          multiSelect: false,
          options: [{ label: 'Ann' }, { label: 'Bob', recommended: true }]
        },
        { question: 'Anything else?', multiSelect: false, options: [], required: true }
      ]
    }

    expect(parseInteractivePrompt(JSON.stringify(input), 'ask', 'omp')).toEqual({
      kind: 'question',
      prompt
    })
    expect(parseAskFromToolInput('ask', input)).toEqual(prompt)
  })

  it('reads hostile nesting without overflowing the stack', () => {
    const html = `<form>${'<i>'.repeat(5_000)}<p>Which?</p><input type="checkbox" name="pick"></form>`
    expect(parseAskFromToolInput('ask', { html })).toEqual({
      questions: [{ question: 'Which?', multiSelect: true, options: [{ label: 'pick' }] }]
    })
  })

  it('never resolves tag or entity names through the prototype', () => {
    const html =
      '<form><constructor><label>&constructor; <input name="a"></label></constructor></form>'
    expect(parseAskFromToolInput('ask', { html })?.questions[0]?.question).toBe('&constructor;')
  })

  it("ends a tag at '>' when an unquoted attribute value holds an apostrophe", () => {
    const html = `<form><input type=checkbox name=ok aria-label=Don't><label>Next <input name="b"></label></form>`
    expect(parseAskFromToolInput('ask', { html })?.questions.map((q) => q.question)).toEqual([
      "Don't",
      'Next'
    ])
  })
})
