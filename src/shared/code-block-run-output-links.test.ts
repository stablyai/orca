import { describe, expect, it } from 'vitest'
import { codeBlockRunOutputSegments } from './code-block-run-output-links'

describe('codeBlockRunOutputSegments', () => {
  it('links only http(s) URLs, whole, and rejoins to the output', () => {
    const url = `https://accounts.example.com/o/oauth2/auth?response_type=code&client_id=${'a'.repeat(300)}&scope=openid`
    const output = `Please visit the following URL:\n${url}\nfile:///etc/passwd javascript:alert(1) x-app://open\nhttp://localhost:8080/cb).`
    const segments = codeBlockRunOutputSegments(output)
    expect(segments.map((s) => s.text).join('')).toBe(output)
    expect(segments.filter((s) => s.url).map((s) => s.url)).toEqual([
      url,
      'http://localhost:8080/cb'
    ])
  })
})
