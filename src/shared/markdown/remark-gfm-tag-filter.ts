import type { Nodes, Root } from 'mdast'

// GFM's tagfilter, as GitHub applies it: these tags switch the HTML parser to raw text, so the prose
// after one would become the element's content and be sanitized away. Escaping `<` shows them as text.
// The HTML parser also ends the name at a form feed or any `/` (cmark-gfm only at whitespace or
// `/>`); escape those openers too, or an escaped closer would leave such a script open.
const RAW_TEXT_TAG =
  /<(?=\/?(?:title|textarea|style|xmp|iframe|noembed|noframes|script|plaintext)[\t\n\f\r />])/gi

function filterRawTextTags(node: Nodes): void {
  if (node.type === 'html') {
    node.value = node.value.replace(RAW_TEXT_TAG, '&lt;')
  } else if ('children' in node) {
    node.children.forEach(filterRawTextTags)
  }
}

export function remarkGfmTagFilter(): (tree: Root) => void {
  return filterRawTextTags
}
