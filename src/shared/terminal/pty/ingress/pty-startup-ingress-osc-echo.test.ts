import { expect, it } from 'vitest'
import { PtyStartupIngress } from './pty-startup-ingress'

it('delivers an OSC terminator once while still suppressing a split readline echo', () => {
  let text = ''
  let end = 0
  const ingress = new PtyStartupIngress({
    write: () => {},
    onEmission: ({ data, rawStartSeq, rawEndSeq }) => {
      expect(rawStartSeq).toBe(end)
      end = rawEndSeq
      text += data
    }
  })
  ingress.answerLiveQueryReply('\x1b]11;rgb:00/00/00\x1b\\')
  ingress.accept('\x1b]4;2;?\x07')
  expect(text).toBe('\x1b]4;2;?\x07')

  ingress.answerLiveQueryReply('\x1b]4;2;rgb:aa/bb/cc\x1b\\')
  ingress.accept('4;2;rgb:aa/bb/cc')
  expect(text).toBe('\x1b]4;2;?\x074;2;rgb:aa/bb/cc')

  ingress.accept('\x1b]2;title')
  ingress.accept('\x07')
  expect(text).toBe('\x1b]4;2;?\x074;2;rgb:aa/bb/cc\x1b]2;title\x07')
  ingress.accept('11;rgb:00/00/00$ ')
  expect(ingress.drainAndClose()).toBe(end)
  expect(text).toBe('\x1b]4;2;?\x074;2;rgb:aa/bb/cc\x1b]2;title\x07$ ')
})

it.each([
  {
    sequence: 'a color change',
    prefix: '',
    afterReply: '\x1b]4;2;rgb:aa/00/00',
    expected: '\x1b]4;2;rgb:aa/00/00$ '
  },
  { sequence: 'an earlier query', prefix: '\x1b]4;2;?', afterReply: '', expected: '\x1b]4;2;?$ ' }
])('keeps a reply echo from finishing $sequence', ({ prefix, afterReply, expected }) => {
  let text = ''
  const ingress = new PtyStartupIngress({
    write: () => {},
    onEmission: ({ data }) => {
      text += data
    }
  })
  ingress.accept(prefix)
  ingress.answerLiveQueryReply('\x1b]11;rgb:00/00/00\x1b\\')
  ingress.accept(afterReply)
  ingress.accept('\x07')
  ingress.accept('11;rgb:00/00/00$ ')
  ingress.drainAndClose()
  expect(text).toBe(expected)
})
