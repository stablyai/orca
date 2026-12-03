import { isRelativeSpecifier } from './identifier-sets.mjs'

/** Collect every binding name introduced by a destructuring/identifier pattern. */
export function collectPatternNames(pattern, out) {
  if (!pattern || typeof pattern !== 'object') {
    return
  }
  switch (pattern.type) {
    case 'Identifier':
      out.push(pattern.name)
      break
    case 'AssignmentPattern':
      collectPatternNames(pattern.left, out)
      break
    case 'RestElement':
      collectPatternNames(pattern.argument, out)
      break
    case 'ArrayPattern':
      for (const elem of pattern.elements ?? []) {
        collectPatternNames(elem, out)
      }
      break
    case 'ObjectPattern':
      for (const prop of pattern.properties ?? []) {
        if (prop.type === 'RestElement') {
          collectPatternNames(prop.argument, out)
        } else {
          collectPatternNames(prop.value, out)
        }
      }
      break
    default:
      break
  }
}

/** Collect all var-hoisted and block-scoped bindings declared in a statement list. */
export function collectScopeBindings(node, isFunctionScope, out) {
  if (!node || typeof node !== 'object') {
    return
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      collectScopeBindings(item, isFunctionScope, out)
    }
    return
  }
  switch (node.type) {
    case 'VariableDeclaration':
      if (node.kind === 'var' || !isFunctionScope) {
        for (const decl of node.declarations ?? []) {
          collectPatternNames(decl.id, out)
        }
      }
      break
    case 'FunctionDeclaration':
      if (node.id?.name) {
        out.push(node.id.name)
      }
      break
    case 'ClassDeclaration':
      if (node.id?.name && !isFunctionScope) {
        out.push(node.id.name)
      }
      break
    case 'FunctionExpression':
    case 'ArrowFunctionExpression':
    case 'ClassExpression':
      break
    case 'BlockStatement':
      if (isFunctionScope) {
        for (const stmt of node.body ?? []) {
          collectScopeBindings(stmt, true, out)
        }
      }
      break
    case 'IfStatement':
      if (isFunctionScope) {
        collectScopeBindings(node.consequent, true, out)
        collectScopeBindings(node.alternate, true, out)
      }
      break
    case 'ForStatement':
    case 'ForInStatement':
    case 'ForOfStatement':
      if (isFunctionScope) {
        collectScopeBindings(node.init ?? node.left, true, out)
        collectScopeBindings(node.body, true, out)
      }
      break
    case 'WhileStatement':
    case 'DoWhileStatement':
    case 'WithStatement':
    case 'LabeledStatement':
      if (isFunctionScope) {
        collectScopeBindings(node.body, true, out)
      }
      break
    case 'SwitchStatement':
      if (isFunctionScope) {
        for (const c of node.cases ?? []) {
          collectScopeBindings(c.consequent, true, out)
        }
      }
      break
    case 'TryStatement':
      if (isFunctionScope) {
        collectScopeBindings(node.block, true, out)
        collectScopeBindings(node.handler?.body, true, out)
        collectScopeBindings(node.finalizer, true, out)
      }
      break
    default:
      break
  }
}

export function extractRequireSpecifier(node) {
  if (
    node &&
    node.type === 'CallExpression' &&
    node.callee?.type === 'Identifier' &&
    node.callee.name === 'require' &&
    node.arguments?.length === 1 &&
    node.arguments[0]?.type === 'Literal' &&
    typeof node.arguments[0].value === 'string'
  ) {
    return node.arguments[0].value
  }
  return null
}

function extractPrimitiveLiteral(node) {
  if (!node) {
    return null
  }
  if (node.type === 'Literal') {
    if (
      typeof node.value === 'string' ||
      typeof node.value === 'number' ||
      typeof node.value === 'boolean' ||
      node.value === null
    ) {
      return JSON.stringify(node.value)
    }
  }
  if (
    node.type === 'UnaryExpression' &&
    node.operator === '-' &&
    node.argument?.type === 'Literal' &&
    typeof node.argument.value === 'number'
  ) {
    return JSON.stringify(-node.argument.value)
  }
  return null
}

/** Build file-level symbol maps (requires, imports, primitive constants) for canonicalization. */
export function collectFileBindings(program) {
  const externalImports = new Map()
  const internalChunks = new Map()
  const internalImportedProps = new Map()
  const primitiveConstants = new Map()
  const topLevelDeclared = new Set()

  for (const stmt of program.body) {
    if (stmt.type === 'ImportDeclaration' && typeof stmt.source?.value === 'string') {
      const spec = stmt.source.value
      const relative = isRelativeSpecifier(spec)
      for (const s of stmt.specifiers ?? []) {
        const local = s.local?.name
        if (!local) {
          continue
        }
        topLevelDeclared.add(local)
        if (!relative) {
          if (s.type === 'ImportDefaultSpecifier') {
            externalImports.set(local, `$req(${JSON.stringify(spec)}).default`)
          } else if (s.type === 'ImportNamespaceSpecifier') {
            externalImports.set(local, `$req(${JSON.stringify(spec)})`)
          } else {
            const imported = s.imported?.name ?? s.imported?.value ?? 'default'
            externalImports.set(local, `$req(${JSON.stringify(spec)}).${imported}`)
          }
        } else if (s.type === 'ImportNamespaceSpecifier' || s.type === 'ImportDefaultSpecifier') {
          internalChunks.set(local, spec)
        } else {
          const imported = s.imported?.name ?? s.imported?.value ?? ''
          internalImportedProps.set(local, { chunk: spec, imported })
        }
      }
      continue
    }

    if (stmt.type === 'FunctionDeclaration' || stmt.type === 'ClassDeclaration') {
      if (stmt.id?.name) {
        topLevelDeclared.add(stmt.id.name)
      }
      continue
    }

    if (stmt.type === 'VariableDeclaration') {
      for (const decl of stmt.declarations ?? []) {
        const names = []
        collectPatternNames(decl.id, names)
        for (const n of names) {
          topLevelDeclared.add(n)
        }
        if (decl.id?.type === 'Identifier' && decl.init) {
          const reqSpec = extractRequireSpecifier(decl.init)
          if (reqSpec) {
            if (isRelativeSpecifier(reqSpec)) {
              internalChunks.set(decl.id.name, reqSpec)
            } else {
              externalImports.set(decl.id.name, `$req(${JSON.stringify(reqSpec)})`)
            }
          } else {
            const lit = extractPrimitiveLiteral(decl.init)
            if (lit !== null) {
              primitiveConstants.set(decl.id.name, lit)
            }
          }
        }
      }
    }
  }

  return {
    externalImports,
    internalChunks,
    internalImportedProps,
    primitiveConstants,
    topLevelDeclared
  }
}
