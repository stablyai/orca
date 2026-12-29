import rehypeRaw from 'rehype-raw'
import rehypeSanitize from 'rehype-sanitize'
import type { Pluggable, PluggableList } from 'unified'
import {
  commentMarkdownRemarkPlugins,
  doubleTildeStrikethrough
} from './comment-markdown-remark-plugins'
import { remarkUnknownHtmlAsText } from './comment-markdown-unknown-html-as-text'
import {
  commentMarkdownAllowedTagNames,
  commentMarkdownSanitizeSchema
} from './comment-markdown-sanitize-schema'
import { remarkChatMath } from './chat-markdown-math'
import { remarkSpacedFileDestinations } from './remark-spaced-file-destinations'
import { remarkCodexFileCitations } from './remark-codex-file-citations'
import { remarkWindowsPaths } from './remark-windows-paths'

// The one plugin list chat prose renders through, so Find on the host matches what the transcript draws.

// Escape HTML before remark-breaks so newlines inside it still break.
export const remarkUnsupportedHtml: Pluggable = remarkUnknownHtmlAsText(
  commentMarkdownAllowedTagNames
)
export const remarkChatTagNames: Pluggable = remarkUnknownHtmlAsText(
  commentMarkdownAllowedTagNames,
  true
)

/** Agent chat prose: unknown HTML as text, ~~double~~ tildes only, whole Windows and spaced paths, then math. */
export const chatMarkdownRemarkPlugins = [
  remarkChatTagNames,
  ...commentMarkdownRemarkPlugins,
  doubleTildeStrikethrough,
  remarkSpacedFileDestinations,
  remarkWindowsPaths,
  remarkCodexFileCitations,
  remarkChatMath
] satisfies PluggableList

// Raw HTML is parsed, then sanitized, before rendering.
export const commentMarkdownRehypePlugins: PluggableList = [
  rehypeRaw,
  [rehypeSanitize, commentMarkdownSanitizeSchema]
]
