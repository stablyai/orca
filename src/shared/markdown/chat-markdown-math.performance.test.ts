import { parse, preprocess } from 'micromark'
import { expect, it } from 'vitest'
import { createChatMathMicromarkExtension } from './chat-markdown-math-micromark'

// Guards PR #66214: paragraph-interrupt flow math lookahead must share failed-search cache.
it.each([100, 200])('scans %i consecutive bracket lines only once', (lines) => {
  const extension = createChatMathMicromarkExtension()
  const flow = extension.flow?.[92]
  if (!flow || Array.isArray(flow) || !('tokenize' in flow)) {
    throw new Error('Expected bracket flow math construct')
  }
  const { tokenize } = flow
  let attempts = 0
  flow.tokenize = function (effects, ok, nok) {
    return tokenize.call(
      this,
      {
        ...effects,
        attempt(...args) {
          attempts++
          return effects.attempt(...args)
        }
      },
      ok,
      nok
    )
  }

  const source = `${'\\[ a\n'.repeat(lines)}\\] x`
  parse({ extensions: [extension] })
    .document()
    .write(preprocess()(source, undefined, true))
  // Each line has one continuation and one possible closer on the next line.
  expect(attempts).toBe(2 * lines)
})
