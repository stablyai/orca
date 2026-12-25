import { describe, expect, it } from 'vitest'
import { createDictationDictionary } from './dictation-term-spelling'

describe('createDictationDictionary', () => {
  it('matches the full Japanese alias before a shorter prefix in the same sentence', () => {
    const spell = createDictationDictionary(
      [
        { term: 'Git', heardAs: 'ギット' },
        { term: 'GitHub', heardAs: 'ギットハブ' }
      ],
      ['ja']
    )

    expect(spell?.('ギットでコミットしてギットハブにプッシュ')).toBe(
      'GitでコミットしてGitHubにプッシュ'
    )
  })

  it('does not rewrite a term it just wrote', () => {
    const spell = createDictationDictionary(
      [
        { term: '中国', heardAs: '中华人民共和国' },
        { term: 'China', heardAs: '中国' }
      ],
      ['zh']
    )

    expect(spell?.('中华人民共和国和中国')).toBe('中国和China')
  })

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
      { term: 'Dubber', heardAs: '두바' },
      { term: 'Jira', heardAs: '지라' }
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
    ['지라나 지라랑 지라는 지라이다', 'Jira나 Jira랑 Jira는 Jira이다'],
    // An ordinary word that only starts like a "heard as" and ends like a particle.
    ['코로나 코로나는 코로나에서', '코로나 코로나는 코로나에서'],
    ['두바이 두바이는 두바이라는', '두바이 두바이는 두바이라는'],
    // A word the "heard as" only starts or ends, or a one-letter stem before a particle, stays as it is.
    ['슈퍼수파베이스', '슈퍼수파베이스'],
    ['고 고가 고마워', 'Go 고가 고마워'],
    ['자 바로 시작하자', '자 바로 시작하자'],
    ['노 드가', '노 드가']
  ])('applies a Korean "heard as" before attached particles: %s', (text, expected) => {
    expect(spell?.(text)).toBe(expected)
  })
})

it('matches a name across its apostrophe without collapsing contractions', () => {
  const spell = createDictationDictionary([{ term: "Let's Encrypt" }, { term: 'Well' }])
  expect(spell?.("we’ll renew the let's encrypt, let’s encrypt and lets encrypt certs")).toBe(
    "we’ll renew the Let's Encrypt, Let's Encrypt and Let's Encrypt certs"
  )
})
