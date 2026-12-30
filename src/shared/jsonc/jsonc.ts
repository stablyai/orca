// Adapted from jsonc-parser (MIT), Copyright (c) Microsoft Corporation. See ./LICENSE.

export { applyEdits, modify } from './jsonc-edit'
export { format } from './jsonc-format'
export { createScanner } from './jsonc-scanner'
export { parseTree } from './jsonc-tree-parser'
export { findNodeAtLocation, getNodeValue, stripComments } from './jsonc-tree-queries'
export type {
  Edit,
  FormattingOptions,
  ModificationOptions,
  Node,
  ParseError,
  Segment
} from './jsonc-types'
export { parse } from './jsonc-value-parser'
export { visit } from './jsonc-visit'
