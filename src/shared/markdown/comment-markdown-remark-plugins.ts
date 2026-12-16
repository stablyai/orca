import remarkGfm from 'remark-gfm'
import type { Pluggable } from 'unified'
import { remarkGitHubCallouts } from './remark-github-callouts'
import { remarkLineBreaks } from './remark-line-breaks'
import { remarkSkipImpossibleGfm } from './remark-gfm-probes'
import { remarkGfmTagFilter } from './remark-gfm-tag-filter'
import { commentMarkdownParsePlugins } from '../comment-markdown-parse-plugins'

// Keep image-source discovery on the same grammar as the rendered prose.
export const commentMarkdownRemarkPlugins = [
  ...commentMarkdownParsePlugins,
  remarkSkipImpossibleGfm,
  remarkGitHubCallouts,
  remarkLineBreaks,
  remarkGfmTagFilter
]

// Agents write ranges like 1~2, so agent text strikes only ~~double~~ tildes, as mobile does.
// unified merges these options into the shared remark-gfm entry instead of adding a second one.
export const doubleTildeStrikethrough: Pluggable = [remarkGfm, { singleTilde: false }]
