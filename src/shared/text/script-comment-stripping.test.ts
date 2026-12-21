import { expect, it } from 'vitest'
import { pluginHostCallFindings } from '../plugins/authoring/plugin-host-call-checks'
import type { PluginManifest } from '../plugins/manifest/plugin-manifest'
import { stripScriptComments } from './script-comment-stripping'

it('strips inline comments after closing tags and preserves regexes after less-than', () => {
  const html =
    '<head></head><script data-x=a<b>/* block */x</foo>[/*]/.source; x < /[/*]/.source;</script>' +
    '<div>Hi</div><script>// line\nready()</script>'

  expect(stripScriptComments(html, true)).toBe(
    '<head></head><script data-x=a<b> x</foo>[/*]/.source; x < /[/*]/.source;</script>' +
      '<div>Hi</div><script> \nready()</script>'
  )
})

it('limits JS comment stripping to HTML script elements and ignores script tags inside script text', () => {
  const htmlWithUrl =
    "<div></div>https://example.com<script>orca.host.call('shell.openExternal')</script>"
  expect(stripScriptComments(htmlWithUrl, true)).toBe(htmlWithUrl)

  const htmlWithQuotedTag =
    '<script>s="<script "</script><script>/* orca.host.call(\'shell.fake\') */ready()</script>'
  expect(stripScriptComments(htmlWithQuotedTag, true)).toBe(
    '<script>s="<script "</script><script> ready()</script>'
  )

  const htmlWithAttrScript =
    '<div data-example="<script>">"//</div><script>orca.host.call(\'workspace.nonexistent\')</script>'
  expect(stripScriptComments(htmlWithAttrScript, true)).toBe(htmlWithAttrScript)

  const htmlWithCommentInScript =
    "<!--<script>orca.host.call('shell.fake')</script>--><script>s=\"<!--\";orca.host.call('shell.openExternal')</script>"
  expect(stripScriptComments(htmlWithCommentInScript, true)).toBe(
    ' <script>s="<!--";orca.host.call(\'shell.openExternal\')</script>'
  )
})

it('blanks HTML style bodies without letting style raw text swallow or corrupt scripts', () => {
  const leadingStyle =
    "<style>/* orca.host.call('workspace.obsolete') */ body { color: red; }</style>" +
    "<script>/* orca.host.call('workspace.commented') */orca.host.call('shell.openExternal')</script>"
  expect(stripScriptComments(leadingStyle, true)).toBe(
    "<style> </style><script> orca.host.call('shell.openExternal')</script>"
  )

  const styleRawText =
    '<head><STYLE data-x="a>b">/* <!-- <script> */ .a::after { content: "orca.host.call(\'workspace.obsolete\')"; }</STYLE ></head>' +
    "<styled-box>keep</styled-box><script>s='<style>/* </style> */';orca.host.call('workspace.real')</script>"
  expect(stripScriptComments(styleRawText, true)).toBe(
    '<head><STYLE data-x="a>b"> </STYLE ></head>' +
      "<styled-box>keep</styled-box><script>s='<style>/* </style> */';orca.host.call('workspace.real')</script>"
  )

  expect(stripScriptComments("<style>/* orca.host.call('workspace.obsolete') */", true)).toBe(
    '<style> '
  )
  const svgSelfClosingStyle = "<svg><style/></svg><script>orca.host.call('workspace.live')</script>"
  expect(stripScriptComments(svgSelfClosingStyle, true)).toBe(svgSelfClosingStyle)
})

it('tracks template literal interpolations so nested templates, strings, regexes and comments stay accurate', () => {
  const nestedTemplateWithCommentChars = [
    'const banner = `header ${wrap(`/*`)}`',
    "orca.host.call('workspace.nonexistent')"
  ].join('\n')
  expect(stripScriptComments(nestedTemplateWithCommentChars, false)).toBe(
    nestedTemplateWithCommentChars
  )

  const backtickInInterpolationRegex = [
    'const clean = `code: ${raw.replace(/`/g, "\'")}`',
    "// orca.host.call('workspace.obsolete')"
  ].join('\n')
  expect(stripScriptComments(backtickInInterpolationRegex, false)).toBe(
    ['const clean = `code: ${raw.replace(/`/g, "\'")}`', ' '].join('\n')
  )

  const backtickInInterpolationString = [
    'const clean = `code: ${raw.replace("`", "\'")}`',
    "// orca.host.call('workspace.obsolete')"
  ].join('\n')
  expect(stripScriptComments(backtickInInterpolationString, false)).toBe(
    ['const clean = `code: ${raw.replace("`", "\'")}`', ' '].join('\n')
  )

  const commentInsideInterpolation =
    "const msg = `/* keep */ ${/* orca.host.call('workspace.obsolete') */ status} // keep`"
  expect(stripScriptComments(commentInsideInterpolation, false)).toBe(
    'const msg = `/* keep */ ${  status} // keep`'
  )

  const nestedBracesAndEscapes = [
    'const a = `cfg: ${format({ k: `/*`, r: /\\d{2}/, s: "}" })} \\${/* keep */} \\\\${/* drop */ 1}`',
    "// orca.host.call('workspace.obsolete')"
  ].join('\n')
  expect(stripScriptComments(nestedBracesAndEscapes, false)).toBe(
    [
      'const a = `cfg: ${format({ k: `/*`, r: /\\d{2}/, s: "}" })} \\${/* keep */} \\\\${  1}`',
      ' '
    ].join('\n')
  )

  const htmlNestedTemplate =
    "<script>const s = `a ${f(`/*`)}`; orca.host.call('workspace.live')</script>"
  expect(stripScriptComments(htmlNestedTemplate, true)).toBe(htmlNestedTemplate)
})

it('recognizes regex literals after JS keywords and keeps division after property access or ++/--', () => {
  const regexAfterReturn = [
    'function hasComment(s) { return /[/*]/.test(s) }',
    "orca.host.call('workspace.nonexistent')"
  ].join('\n')
  expect(stripScriptComments(regexAfterReturn, false)).toBe(regexAfterReturn)

  const regexAfterKeywordAndComment = [
    'function check(s) { return /* note */ /[/*]/.test(s) }',
    "orca.host.call('workspace.nonexistent')"
  ].join('\n')
  expect(stripScriptComments(regexAfterKeywordAndComment, false)).toBe(
    [
      'function check(s) { return   /[/*]/.test(s) }',
      "orca.host.call('workspace.nonexistent')"
    ].join('\n')
  )

  const regexAfterOtherKeywords = [
    'const a = typeof /[/*]/',
    'switch (x) { case /[/*]/.source: break }',
    "orca.host.call('workspace.nonexistent')"
  ].join('\n')
  expect(stripScriptComments(regexAfterOtherKeywords, false)).toBe(regexAfterOtherKeywords)

  const divisionAfterMemberKeyword =
    "const x = obj.return / b /* orca.host.call('workspace.obsolete') */ / c"
  expect(stripScriptComments(divisionAfterMemberKeyword, false)).toBe(
    'const x = obj.return / b   / c'
  )

  const divisionAfterPostfix =
    "const ratio = a++ / b /* orca.host.call('workspace.obsolete') */ / c; const d = n-- / m /* orca.host.call('workspace.obsolete') */ / k"
  expect(stripScriptComments(divisionAfterPostfix, false)).toBe(
    'const ratio = a++ / b   / c; const d = n-- / m   / k'
  )

  const regexAfterDivision = [
    'const x = a / /[/*]/.source',
    "orca.host.call('workspace.nonexistent')"
  ].join('\n')
  expect(stripScriptComments(regexAfterDivision, false)).toBe(regexAfterDivision)
})

it('keeps plugin host-call validation accurate across template interpolations and keyword regexes', async () => {
  const manifest = {
    manifestVersion: 2,
    id: 'demo',
    publisher: 'test',
    name: 'Demo',
    version: '1.0.0',
    main: 'worker.js',
    engines: { orca: '>=1.4.200' },
    contributes: { panels: [], customEditors: [] }
  } as unknown as PluginManifest

  const check = (source: string) =>
    pluginHostCallFindings(manifest, async (path) =>
      path === 'worker.js' ? { text: source } : null
    )

  const missedAfterNestedTemplate = await check(
    ['const banner = `header ${wrap(`/*`)}`', "orca.host.call('workspace.nonexistent')"].join('\n')
  )
  expect(missedAfterNestedTemplate.errors).toHaveLength(1)
  expect(missedAfterNestedTemplate.errors[0]).toContain('workspace.nonexistent')

  const missedAfterReturnRegex = await check(
    ['function f(s) { return /[/*]/.test(s) }', "orca.host.call('workspace.nonexistent')"].join(
      '\n'
    )
  )
  expect(missedAfterReturnRegex.errors).toHaveLength(1)
  expect(missedAfterReturnRegex.errors[0]).toContain('workspace.nonexistent')

  const cleanCommentedCalls = await check(
    [
      'const a = `code: ${raw.replace(/`/g, "\'")}`',
      "// orca.host.call('workspace.obsolete')",
      "const b = `status: ${/* orca.host.call('workspace.obsolete') */ status}`",
      "const c = a++ / b /* orca.host.call('workspace.obsolete') */ / d"
    ].join('\n')
  )
  expect(cleanCommentedCalls).toEqual({ errors: [], warnings: [] })
})
