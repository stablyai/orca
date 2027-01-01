import { describe, expect, it } from 'vitest'
import { matchesAppQuery } from './bot-app-search'
import { BOT_MCP_APPS } from './connectors/bot-mcp-apps'

const found = (query: string): string[] =>
  BOT_MCP_APPS.filter((app) => matchesAppQuery(query, app.name, app.line)).map((app) => app.id)

describe('matchesAppQuery', () => {
  it.each(['opennoe', 'OpenNöe', 'opennöe', 'OPENNÖE', 'openno\u0308e', ' opennoe '])(
    'finds OpenNöe by %j',
    (query) => {
      expect(found(query)).toEqual(['opennoe'])
    }
  )

  it('finds the other apps as before', () => {
    expect(found('git')).toEqual(['gitlab'])
    expect(found('conversations')).toEqual(['intercom'])
    expect(found('no such app')).toEqual([])
    expect(found('')).toHaveLength(BOT_MCP_APPS.length)
  })

  it.each([
    ['메모리', '프로젝트 메모리 공유', true],
    ['메머', '프로젝트 메모리 공유', false],
    ['ガイド', 'ガイドを検索', true],
    ['カイト', 'ガイドを検索', false],
    ['мои', 'мой проект', false],
    ['istanbul', 'İstanbul', true],
    ['ışık', 'Işık', true]
  ])('%s in %s: %s', (query, text, shown) => {
    expect(matchesAppQuery(query, text)).toBe(shown)
  })
})
