export type MarkdownLineNumberSettings = {
  /** Source-file line number beside each rendered Markdown block; absent = off. */
  markdownSourceLineNumbers?: boolean
  /** 1-based line numbers inside rendered Markdown code blocks; absent = off. */
  markdownCodeBlockLineNumbers?: boolean
}
