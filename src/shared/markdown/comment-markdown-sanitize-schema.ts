import { defaultSchema, type Options as SanitizeSchema } from 'rehype-sanitize'
import { GITHUB_CALLOUT_SANITIZE_ATTRIBUTE } from '../github/markdown/github-callouts'
import { MARKDOWN_LITERAL_TEXT_CLASS } from './markdown-parse-bounds'

export const commentMarkdownSanitizeSchema: SanitizeSchema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), 'details', 'summary', 'sub', 'sup', 'ins', 'kbd'],
  attributes: {
    ...defaultSchema.attributes,
    a: [...(defaultSchema.attributes?.a ?? []), 'href', 'title'],
    blockquote: [
      ...(defaultSchema.attributes?.blockquote ?? []),
      GITHUB_CALLOUT_SANITIZE_ATTRIBUTE
    ],
    details: [...(defaultSchema.attributes?.details ?? []), 'open'],
    img: [...(defaultSchema.attributes?.img ?? []), 'src', 'alt', 'title', 'width', 'height'],
    input: [...(defaultSchema.attributes?.input ?? []), 'type', 'checked', 'disabled'],
    code: [
      ...(defaultSchema.attributes?.code ?? []),
      ['className', 'language-math', 'math-inline', 'math-display']
    ],
    span: [
      ...(defaultSchema.attributes?.span ?? []),
      [
        'className',
        'language-math',
        'math-inline',
        'math-display',
        'whitespace-pre-wrap',
        MARKDOWN_LITERAL_TEXT_CLASS
      ]
    ],
    div: [
      ...(defaultSchema.attributes?.div ?? []),
      ['className', 'language-math', 'math-inline', 'math-display', 'whitespace-pre-wrap']
    ],
    td: [...(defaultSchema.attributes?.td ?? []), 'align'],
    th: [...(defaultSchema.attributes?.th ?? []), 'align']
  },
  protocols: {
    ...defaultSchema.protocols,
    // Allow file links through sanitize for native chat; other surfaces still strip them in URL transformation.
    href: [...(defaultSchema.protocols?.href ?? []), 'file'],
    src: [...(defaultSchema.protocols?.src ?? []), 'data', 'blob', 'orca-jira-image']
  }
}

export const commentMarkdownAllowedTagNames: ReadonlySet<string> = new Set(
  (commentMarkdownSanitizeSchema.tagNames ?? []).map((name) => name.toLowerCase())
)
