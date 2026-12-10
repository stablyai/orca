import { describe, expect, it, vi } from 'vitest'
import { createBotRequestMailAnswers } from './bot-request-mail-answers'

describe('bot request mail answers', () => {
  it('keeps a shown answer past the cap and drops the oldest unshown one', () => {
    const answers = createBotRequestMailAnswers(2)
    const release = answers.show('a')
    answers.settle('a', true)
    answers.settle('b', true)
    answers.settle('c', true)
    expect(answers.confirmed('a')).toBe(true)
    expect(answers.confirmed('b')).toBe(false)
    expect(answers.size()).toBe(2)
    release()
    expect(answers.size()).toBe(2)
  })

  it('drops answers past the cap once the rows showing them unmount', () => {
    const answers = createBotRequestMailAnswers(1)
    const releases = ['a', 'b', 'c'].map((key) => {
      const release = answers.show(key)
      answers.settle(key, true)
      return release
    })
    // All three are shown, so all three stay.
    expect(answers.size()).toBe(3)
    for (const release of releases) {
      release()
    }
    expect(answers.size()).toBe(1)
    expect(answers.confirmed('c')).toBe(true)
  })

  it('keeps an answer while any row still shows it', () => {
    const answers = createBotRequestMailAnswers(1)
    const first = answers.show('a')
    const second = answers.show('a')
    answers.settle('a', true)
    first()
    answers.settle('b', false)
    expect(answers.confirmed('a')).toBe(true)
    second()
    answers.settle('c', true)
    expect(answers.confirmed('a')).toBe(false)
    expect(answers.confirmed('c')).toBe(true)
  })

  it('redraws only the rows showing the answered request', () => {
    const answers = createBotRequestMailAnswers()
    const mine = vi.fn()
    const other = vi.fn()
    answers.subscribe('a', mine)
    const stop = answers.subscribe('b', other)
    answers.settle('a', true)
    expect(mine).toHaveBeenCalledTimes(1)
    expect(other).not.toHaveBeenCalled()
    stop()
    answers.settle('b', true)
    expect(other).not.toHaveBeenCalled()
  })

  it('asks once at a time, and again after a read that failed', () => {
    const answers = createBotRequestMailAnswers()
    expect(answers.startAsking('a')).toBe(true)
    expect(answers.startAsking('a')).toBe(false)
    answers.settle('a', undefined)
    expect(answers.startAsking('a')).toBe(true)
    answers.settle('a', false)
    expect(answers.startAsking('a')).toBe(false)
    expect(answers.confirmed('a')).toBe(false)
  })
})
