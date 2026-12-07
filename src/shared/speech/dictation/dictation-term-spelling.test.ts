import { describe, expect, it } from 'vitest'
import { createDictationDictionary } from './dictation-term-spelling'

describe('createDictationDictionary', () => {
  const spell = createDictationDictionary(
    [
      { term: 'Github' },
      { term: 'Supabase', heardAs: '수파베이스' },
      { term: 'Git', heardAs: '깃' },
      { term: 'GitHub', heardAs: '깃 허브' },
      { term: 'React Query', heardAs: '리액트쿼리' },
      { term: '.NET', heardAs: '닷넷' },
      { term: 'Go', heardAs: '고' },
      { term: 'Java', heardAs: '자바' },
      { term: 'Node', heardAs: '노드' },
      { term: 'Coro', heardAs: '코로' },
      { term: 'Notion', heardAs: '노션' },
      { term: 'Jira', heardAs: '지라' },
      { term: 'Google', heardAs: '구글' },
      { term: 'AI' }
    ],
    ['ko']
  )

  it.each([
    ['수파베이스를 연결해', 'Supabase를 연결해'],
    ['수파 베이스란', 'Supabase란'],
    ['깃허브에서는 깃 허브로', 'GitHub에서는 GitHub로'],
    ['리액트 쿼리랑', 'React Query랑'],
    ['app.닷넷은', 'app.NET은'],
    ['노드엔 자바', 'Node엔 Java'],
    ['노션은 지라를 구글로', 'Notion은 Jira를 Google로'],
    ['코로를 코로에서', 'Coro를 Coro에서'],
    // Ambiguous 1-char particles on 2-syllable stems and batchim-mismatched particles stay untouched.
    ['코로나', '코로나'],
    ['코로나는 코로나가 코로나에서 코로나도', '코로나는 코로나가 코로나에서 코로나도'],
    ['코로에는 코로라도', 'Coro에는 Coro라도'],
    // A Latin stem has no such collision, so it keeps every particle.
    ['ai랑 ai나 ai는', 'AI랑 AI나 AI는'],
    ['노션가 노션를 노션로', '노션가 노션를 노션로'],
    ['지라은 지라으로 구글으로', '지라은 지라으로 구글으로'],
    // A word the "heard as" only starts or ends, or a one-letter stem before a particle, stays as it is.
    ['슈퍼수파베이스', '슈퍼수파베이스'],
    ['고 고가 고마워', 'Go 고가 고마워'],
    ['자 바로 시작하자', '자 바로 시작하자'],
    ['노 드가', '노 드가']
  ])('applies a Korean "heard as" before attached particles: %s', (text, expected) => {
    expect(spell?.(text)).toBe(expected)
  })
})
