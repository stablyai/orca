import { describe, expect, it } from 'vitest'
import { parseJjWorkspaceList } from './jj-workspace-list'

describe('parseJjWorkspaceList', () => {
  it('reads one workspace per line, keeping path bytes and missing roots', () => {
    const stdout = [
      '{"name":"default","root":"/repos/my project ","current":true}',
      '{"name":"legacy","root":null,"current":false}',
      '{"name":"win","root":"C:\\\\repos\\\\ws","current":false}',
      ''
    ].join('\n')
    expect(parseJjWorkspaceList(stdout)).toEqual([
      { name: 'default', root: '/repos/my project ', current: true },
      { name: 'legacy', root: null, current: false },
      { name: 'win', root: 'C:\\repos\\ws', current: false }
    ])
  })

  it('rejects the whole listing when any line is not a workspace object', () => {
    const valid = '{"name":"default","root":"/a","current":true}\n'
    expect(parseJjWorkspaceList(`${valid}default: abc123\n`)).toBeNull()
    expect(parseJjWorkspaceList('{"root":"/a","current":true}\n')).toBeNull()
    expect(parseJjWorkspaceList('{"name":"default","root":7,"current":true}\n')).toBeNull()
    expect(parseJjWorkspaceList('{"name":"default","root":"/a"}\n')).toBeNull()
  })

  it('treats empty output as no workspaces', () => {
    expect(parseJjWorkspaceList('')).toEqual([])
  })
})
