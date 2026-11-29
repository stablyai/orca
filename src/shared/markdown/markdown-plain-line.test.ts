import { describe, expect, it } from 'vitest'
import { markdownPlainText } from './markdown-plain-line'

describe('markdownPlainText', () => {
  it('reads bold text as plain words', () => {
    expect(markdownPlainText('**Ready** to review')).toBe('Ready to review')
  })

  it('joins each line of Markdown into one line of plain words, keeping snake_case and code', () => {
    expect(
      markdownPlainText('## Done\n- **Fixed** the `user_id` bug\n- updated snake_case_name')
    ).toBe('Done Fixed the user_id bug updated snake_case_name')
  })
})
