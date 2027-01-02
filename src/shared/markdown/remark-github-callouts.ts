import type { Root } from 'mdast'
import { forEachGitHubCallout } from '../github/markdown/github-callouts'

export function remarkGitHubCallouts({ markBody = false } = {}): (tree: Root) => void {
  return (tree) =>
    forEachGitHubCallout(tree, (quote, kind, body) => {
      quote.data = { ...quote.data, hProperties: { ...quote.data?.hProperties, dataCallout: kind } }
      if (markBody && body) {
        body.data = {
          ...body.data,
          hProperties: { ...body.data?.hProperties, dataCalloutBody: 'true' }
        }
      }
    })
}
