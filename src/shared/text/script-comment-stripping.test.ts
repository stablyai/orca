import { expect, it } from 'vitest'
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
