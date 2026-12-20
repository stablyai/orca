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
