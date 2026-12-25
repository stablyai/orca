// Scans Markdown for image destinations outside code blocks and inline code spans. The pinned
// CommonMark parser supplies the grammar: multiline/container reference definitions, code fences
// inside blockquotes and lists, and image syntax that only appears inside a link destination or a
// definition title is never an image node.
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type { Nodes, RootContent } from 'mdast'

const parser = unified().use(remarkParse).freeze()

function isParent(node: Nodes): node is Nodes & { children: readonly RootContent[] } {
  return 'children' in node && Array.isArray(node.children)
}

/** Every reference definition, first definition for a label wins (CommonMark). */
function collectDefinitions(root: RootContent[]): Map<string, string> {
  const definitions = new Map<string, string>()
  const visit = (nodes: readonly RootContent[]): void => {
    for (const node of nodes) {
      if (node.type === 'definition') {
        if (node.identifier && !definitions.has(node.identifier)) {
          definitions.set(node.identifier, node.url)
        }
      } else if (isParent(node)) {
        visit(node.children)
      }
    }
  }
  visit(root)
  return definitions
}

function visitImages(
  nodes: readonly RootContent[],
  definitions: ReadonlyMap<string, string>,
  visit: (destination: string) => void
): void {
  for (const node of nodes) {
    if (node.type === 'image') {
      if (node.url) {
        visit(node.url)
      }
      continue
    }
    if (node.type === 'imageReference') {
      const destination = node.identifier ? definitions.get(node.identifier) : undefined
      if (destination) {
        visit(destination)
      }
      continue
    }
    if (isParent(node)) {
      visitImages(node.children, definitions, visit)
    }
  }
}

/** Visits every rendered Markdown image destination in source order, including reference images. */
export function forEachMarkdownImageDestination(
  markdown: string,
  visit: (destination: string) => void
): void {
  if (!markdown.includes('![')) {
    return
  }
  let root: RootContent[]
  try {
    const tree = parser.parse(markdown)
    root = tree.children
  } catch {
    // An unparseable document renders no images; leave every attachment in the bottom strip.
    return
  }
  const definitions = collectDefinitions(root)
  visitImages(root, definitions, visit)
}
