import type { Root } from 'mdast'
import { forEachGitHubCallout } from '../github/markdown/github-callouts'

export function remarkGitHubCallouts(): (tree: Root) => void {
  return (tree) =>
    forEachGitHubCallout(tree, (quote, kind) => {
      quote.data = { ...quote.data, hProperties: { ...quote.data?.hProperties, dataCallout: kind } }
    })
}
