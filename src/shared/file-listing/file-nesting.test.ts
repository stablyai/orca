import { describe, expect, it } from 'vitest'
import { groupNestedFiles, parseFileNestingConfig } from './file-nesting'

function nest(names: string[], patterns: Record<string, string>, caseInsensitive = false) {
  return Object.fromEntries(groupNestedFiles(names, 'src', patterns, { caseInsensitive }))
}

describe('parseFileNestingConfig', () => {
  it('reads JSON with comments and merges patterns over the VS Code defaults', () => {
    const config = parseFileNestingConfig(`{
      // nesting
      "explorer.fileNesting.enabled": true,
      "explorer.fileNesting.expand": false,
      "explorer.fileNesting.patterns": { "*.ts": "", "go.mod": "go.sum", "bad": 3 },
    }`)
    expect(config?.expand).toBe(false)
    expect(config?.patterns['*.ts']).toBe('')
    expect(config?.patterns['go.mod']).toBe('go.sum')
    expect(config?.patterns['*.tsx']).toBe('${capture}.ts')
    expect(config?.patterns.bad).toBeUndefined()
  })

  it('stays off without an explicit enable or with unreadable content', () => {
    expect(parseFileNestingConfig('{"explorer.fileNesting.patterns": {}}')).toBeNull()
    expect(parseFileNestingConfig('{"explorer.fileNesting.enabled": ')).toBeNull()
    expect(parseFileNestingConfig(null)).toBeNull()
  })
})

describe('groupNestedFiles', () => {
  it('flattens transitive matches under the top parent', () => {
    expect(
      nest(['a.js', 'a.js.map', 'a.ts', 'b.js.map'], {
        '*.ts': '${capture}.js',
        '*.js': '${capture}.js.map'
      })
    ).toEqual({ 'a.ts': ['a.js', 'a.js.map'] })
  })

  it('expands each token and child wildcards', () => {
    expect(
      nest(['api.test.ts', 'api.ts', 'api.v2.snap', 'src.md'], {
        'api.ts': '${basename}.*.snap, $(basename).test.${extname}, ${dirname}.md'
      })
    ).toEqual({ 'api.ts': ['api.test.ts', 'api.v2.snap', 'src.md'] })
  })

  it('leaves cycles top-level and never nests a file under itself', () => {
    expect(nest(['a.x', 'a.y'], { '*.x': '${capture}.y', '*.y': '${capture}.x' })).toEqual({})
    expect(nest(['a', 'b', 'c'], { '*': '*' })).toEqual({})
    expect(nest(['b.y', 'a.x', 'r.y'], { '*.x': 'b.y', '*.y': 'a.x', 'r.y': 'a.x' })).toEqual({
      'r.y': ['b.y', 'a.x']
    })
    expect(nest(['a.ts', 'a.d.ts'], { '*.ts': '${capture}.*.ts' })).toEqual({
      'a.ts': ['a.d.ts']
    })
  })

  it('lists a file with two parents under the first only', () => {
    expect(nest(['a.one', 'a.two', 'shared'], { '*.one': 'shared', '*.two': 'shared' })).toEqual({
      'a.one': ['shared']
    })
  })

  it('folds case only on case-insensitive filesystems', () => {
    const patterns = { 'package.json': 'yarn.lock' }
    expect(nest(['Package.json', 'Yarn.lock'], patterns, true)).toEqual({
      'Package.json': ['Yarn.lock']
    })
    expect(nest(['Package.json', 'Yarn.lock'], patterns)).toEqual({})
  })

  it('ignores a star that comes from a file name', () => {
    expect(nest(['*.ts', 'abc.js'], { '*.ts': '${capture}.js' })).toEqual({})
  })
})
