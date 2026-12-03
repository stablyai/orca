import { COMMON_ANCHOR_NOISE, GLOBAL_IDENTIFIERS, isMangledName } from './identifier-sets.mjs'
import { collectPatternNames, collectScopeBindings } from './scope-bindings.mjs'

/**
 * α-canonicalize minified identifiers inside a single top-level AST unit while preserving
 * all property names, string/numeric literals, globals, and external module references.
 * Also extracts distinctive property/string anchors for readable reporting and matching.
 */
export function canonicalizeUnitAst(rootNode, code, baseOffset, fileBindings, options) {
  const { preserveReadableLocals, selfBindingName } = options
  const edits = []
  const anchors = new Set()
  const localRenameStack = []
  let localCounter = 0
  let globalCounter = 0
  const globalMap = new Map()
  const chunkExportMap = new Map()
  let chunkExportCounter = 0

  const addAnchor = (candidate) => {
    if (
      typeof candidate === 'string' &&
      candidate.length >= 4 &&
      candidate.length <= 80 &&
      !COMMON_ANCHOR_NOISE.has(candidate) &&
      anchors.size < 40
    ) {
      anchors.add(candidate)
    }
  }

  const pushScope = (names) => {
    const scopeMap = new Map()
    for (const name of names) {
      if (!name || scopeMap.has(name)) {
        continue
      }
      if (preserveReadableLocals && !isMangledName(name)) {
        scopeMap.set(name, name)
      } else {
        scopeMap.set(name, `_v${localCounter}`)
        localCounter += 1
      }
    }
    localRenameStack.push(scopeMap)
  }

  const popScope = () => {
    localRenameStack.pop()
  }

  const lookupLocal = (name) => {
    for (let i = localRenameStack.length - 1; i >= 0; i -= 1) {
      const hit = localRenameStack[i].get(name)
      if (hit !== undefined) {
        return hit
      }
    }
    return null
  }

  const resolveIdentifier = (name, isUnitSelfDecl) => {
    if (isUnitSelfDecl) {
      return '_self'
    }
    const local = lookupLocal(name)
    if (local !== null) {
      return local
    }
    if (selfBindingName && name === selfBindingName) {
      return '_self'
    }
    if (GLOBAL_IDENTIFIERS.has(name)) {
      return name
    }
    const ext = fileBindings.externalImports.get(name)
    if (ext) {
      return ext
    }
    const chunk = fileBindings.internalChunks.get(name)
    if (chunk) {
      return `$chunk(${JSON.stringify(chunk)})`
    }
    const importedProp = fileBindings.internalImportedProps.get(name)
    if (importedProp) {
      if (!isMangledName(importedProp.imported)) {
        return `$chunk(${JSON.stringify(importedProp.chunk)}).${importedProp.imported}`
      }
      const key = `${importedProp.chunk}::${importedProp.imported}`
      let mapped = chunkExportMap.get(key)
      if (!mapped) {
        mapped = `$chunk(${JSON.stringify(importedProp.chunk)}).$e${chunkExportCounter}`
        chunkExportCounter += 1
        chunkExportMap.set(key, mapped)
      }
      return mapped
    }
    const lit = fileBindings.primitiveConstants.get(name)
    if (lit !== null && lit !== undefined && isMangledName(name)) {
      return `$lit(${lit})`
    }
    if (!isMangledName(name)) {
      addAnchor(name)
      return name
    }
    let mapped = globalMap.get(name)
    if (!mapped) {
      mapped = `$g${globalCounter}`
      globalCounter += 1
      globalMap.set(name, mapped)
    }
    return mapped
  }

  const recordEdit = (node, replacement) => {
    if (typeof node.start !== 'number' || typeof node.end !== 'number') {
      return
    }
    const original = code.slice(node.start, node.end)
    if (original === replacement) {
      return
    }
    edits.push({
      start: node.start - baseOffset,
      end: node.end - baseOffset,
      replacement
    })
  }

  const visitPattern = (pattern, isSelf) => {
    if (!pattern) {
      return
    }
    switch (pattern.type) {
      case 'Identifier':
        recordEdit(pattern, resolveIdentifier(pattern.name, isSelf))
        break
      case 'AssignmentPattern':
        visitPattern(pattern.left, false)
        visit(pattern.right)
        break
      case 'RestElement':
        visitPattern(pattern.argument, false)
        break
      case 'ArrayPattern':
        for (const elem of pattern.elements ?? []) {
          visitPattern(elem, false)
        }
        break
      case 'ObjectPattern':
        for (const prop of pattern.properties ?? []) {
          if (prop.type === 'RestElement') {
            visitPattern(prop.argument, false)
          } else {
            if (prop.computed) {
              visit(prop.key)
            } else if (prop.key?.type === 'Identifier') {
              addAnchor(prop.key.name)
            }
            if (
              prop.shorthand &&
              prop.value?.type === 'Identifier' &&
              prop.key?.type === 'Identifier'
            ) {
              const renamed = resolveIdentifier(prop.value.name, false)
              if (renamed !== prop.key.name) {
                recordEdit(prop, `${prop.key.name}: ${renamed}`)
              }
            } else if (
              prop.shorthand &&
              prop.value?.type === 'AssignmentPattern' &&
              prop.value.left?.type === 'Identifier' &&
              prop.key?.type === 'Identifier'
            ) {
              const renamed = resolveIdentifier(prop.value.left.name, false)
              if (renamed !== prop.key.name) {
                recordEdit(prop.value.left, `${prop.key.name}: ${renamed}`)
              }
              visit(prop.value.right)
            } else {
              visitPattern(prop.value, false)
            }
          }
        }
        break
      default:
        break
    }
  }

  const visitFunction = (fnNode, isUnitSelfDecl) => {
    if (fnNode.id?.type === 'Identifier') {
      if (isUnitSelfDecl) {
        if (!isMangledName(fnNode.id.name)) {
          addAnchor(fnNode.id.name)
        }
        recordEdit(fnNode.id, '_self')
      } else if (fnNode.type === 'FunctionDeclaration') {
        recordEdit(fnNode.id, resolveIdentifier(fnNode.id.name, false))
      }
    }
    const fnBindings = []
    if (fnNode.type === 'FunctionExpression' && fnNode.id?.name) {
      fnBindings.push(fnNode.id.name)
    }
    for (const p of fnNode.params ?? []) {
      collectPatternNames(p, fnBindings)
    }
    if (fnNode.body?.type === 'BlockStatement') {
      collectScopeBindings(fnNode.body.body, true, fnBindings)
      collectScopeBindings(fnNode.body.body, false, fnBindings)
    }
    pushScope(fnBindings)
    if (fnNode.type === 'FunctionExpression' && fnNode.id?.type === 'Identifier') {
      recordEdit(fnNode.id, resolveIdentifier(fnNode.id.name, false))
    }
    for (const p of fnNode.params ?? []) {
      visitPattern(p, false)
    }
    if (fnNode.body?.type === 'BlockStatement') {
      for (const stmt of fnNode.body.body ?? []) {
        visit(stmt)
      }
    } else {
      visit(fnNode.body)
    }
    popScope()
  }

  const visitClass = (clsNode, isUnitSelfDecl) => {
    if (clsNode.id?.type === 'Identifier') {
      if (!isMangledName(clsNode.id.name)) {
        addAnchor(clsNode.id.name)
      }
      if (isUnitSelfDecl) {
        recordEdit(clsNode.id, '_self')
      } else if (clsNode.type === 'ClassDeclaration') {
        recordEdit(clsNode.id, resolveIdentifier(clsNode.id.name, false))
      }
    }
    const pushedClassScope = clsNode.type === 'ClassExpression' && Boolean(clsNode.id?.name)
    if (pushedClassScope) {
      pushScope([clsNode.id.name])
      recordEdit(clsNode.id, resolveIdentifier(clsNode.id.name, false))
    }
    visit(clsNode.superClass)
    for (const elem of clsNode.body?.body ?? []) {
      if (elem.type === 'StaticBlock') {
        const blockNames = []
        collectScopeBindings(elem.body, false, blockNames)
        pushScope(blockNames)
        for (const s of elem.body ?? []) {
          visit(s)
        }
        popScope()
      } else {
        if (elem.computed) {
          visit(elem.key)
        } else if (elem.key?.type === 'Identifier') {
          addAnchor(elem.key.name)
        }
        visit(elem.value)
      }
    }
    if (pushedClassScope) {
      popScope()
    }
  }

  const visit = (node) => {
    if (!node || typeof node !== 'object') {
      return
    }
    switch (node.type) {
      case 'Identifier':
        recordEdit(node, resolveIdentifier(node.name, false))
        break
      case 'Literal':
        if (
          typeof node.value === 'string' &&
          node.value.length >= 5 &&
          node.value.length <= 64 &&
          /^[A-Za-z0-9_.:/-]+$/.test(node.value) &&
          !node.value.startsWith('./')
        ) {
          addAnchor(JSON.stringify(node.value))
        }
        break
      case 'CallExpression': {
        // Normalize Vite's auto-generated __vite__mapDeps([0, 1, ...]) preload index arrays.
        if (
          node.callee?.type === 'Identifier' &&
          node.callee.name === '__vite__mapDeps' &&
          node.arguments?.length === 1 &&
          node.arguments[0]?.type === 'ArrayExpression' &&
          node.arguments[0].elements?.every(
            (el) => el?.type === 'Literal' && typeof el.value === 'number'
          )
        ) {
          recordEdit(node, '__vite__mapDeps([...])')
          break
        }
        visit(node.callee)
        for (const arg of node.arguments ?? []) {
          visit(arg)
        }
        break
      }
      case 'MemberExpression': {
        if (
          !node.computed &&
          node.object?.type === 'Identifier' &&
          lookupLocal(node.object.name) === null &&
          fileBindings.internalChunks.has(node.object.name) &&
          node.property?.type === 'Identifier' &&
          isMangledName(node.property.name)
        ) {
          const chunk = fileBindings.internalChunks.get(node.object.name)
          const key = `${chunk}::${node.property.name}`
          let mapped = chunkExportMap.get(key)
          if (!mapped) {
            mapped = `$chunk(${JSON.stringify(chunk)}).$e${chunkExportCounter}`
            chunkExportCounter += 1
            chunkExportMap.set(key, mapped)
          }
          recordEdit(node, mapped)
          break
        }
        visit(node.object)
        if (node.computed) {
          visit(node.property)
        } else if (node.property?.type === 'Identifier') {
          addAnchor(node.property.name)
        }
        break
      }
      case 'ObjectExpression':
        for (const prop of node.properties ?? []) {
          if (prop.type === 'SpreadElement') {
            visit(prop.argument)
          } else {
            if (prop.computed) {
              visit(prop.key)
            } else if (prop.key?.type === 'Identifier') {
              addAnchor(prop.key.name)
            }
            if (
              prop.shorthand &&
              prop.value?.type === 'Identifier' &&
              prop.key?.type === 'Identifier'
            ) {
              const renamed = resolveIdentifier(prop.value.name, false)
              if (renamed !== prop.key.name) {
                recordEdit(prop, `${prop.key.name}: ${renamed}`)
              }
            } else {
              visit(prop.value)
            }
          }
        }
        break
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        visitFunction(node, false)
        break
      case 'ClassDeclaration':
      case 'ClassExpression':
        visitClass(node, false)
        break
      case 'BlockStatement': {
        const blockNames = []
        collectScopeBindings(node.body, false, blockNames)
        pushScope(blockNames)
        for (const stmt of node.body ?? []) {
          visit(stmt)
        }
        popScope()
        break
      }
      case 'VariableDeclaration':
        for (const decl of node.declarations ?? []) {
          visitPattern(decl.id, false)
          visit(decl.init)
        }
        break
      case 'VariableDeclarator':
        visitPattern(node.id, true)
        visit(node.init)
        break
      case 'ForStatement': {
        const loopNames = []
        if (node.init?.type === 'VariableDeclaration' && node.init.kind !== 'var') {
          collectScopeBindings(node.init, false, loopNames)
        }
        pushScope(loopNames)
        visit(node.init)
        visit(node.test)
        visit(node.update)
        visit(node.body)
        popScope()
        break
      }
      case 'ForInStatement':
      case 'ForOfStatement': {
        const loopNames = []
        if (node.left?.type === 'VariableDeclaration' && node.left.kind !== 'var') {
          collectScopeBindings(node.left, false, loopNames)
        }
        pushScope(loopNames)
        visit(node.left)
        visit(node.right)
        visit(node.body)
        popScope()
        break
      }
      case 'CatchClause': {
        const catchNames = []
        if (node.param) {
          collectPatternNames(node.param, catchNames)
        }
        pushScope(catchNames)
        visitPattern(node.param, false)
        visit(node.body)
        popScope()
        break
      }
      case 'LabeledStatement':
        visit(node.body)
        break
      case 'BreakStatement':
      case 'ContinueStatement':
      case 'MetaProperty':
      case 'ThisExpression':
      case 'Super':
      case 'EmptyStatement':
      case 'DebuggerStatement':
        break
      case 'AssignmentExpression':
        visitPattern(node.left, false)
        if (node.left?.type === 'MemberExpression') {
          visit(node.left)
        }
        visit(node.right)
        break
      default:
        for (const [key, value] of Object.entries(node)) {
          if (
            key === 'type' ||
            key === 'start' ||
            key === 'end' ||
            key === 'loc' ||
            key === 'range'
          ) {
            continue
          }
          if (Array.isArray(value)) {
            for (const item of value) {
              if (item && typeof item === 'object' && typeof item.type === 'string') {
                visit(item)
              }
            }
          } else if (value && typeof value === 'object' && typeof value.type === 'string') {
            visit(value)
          }
        }
    }
  }

  if (rootNode.type === 'FunctionDeclaration') {
    visitFunction(rootNode, true)
  } else if (rootNode.type === 'ClassDeclaration') {
    visitClass(rootNode, true)
  } else if (rootNode.type === 'VariableDeclarator') {
    if (rootNode.id?.type === 'Identifier' && !isMangledName(rootNode.id.name)) {
      addAnchor(rootNode.id.name)
    }
    visitPattern(rootNode.id, true)
    visit(rootNode.init)
  } else {
    visit(rootNode)
  }

  const rawUnit = code.slice(rootNode.start, rootNode.end)
  if (edits.length === 0) {
    return { canonicalCode: rawUnit, anchors: [...anchors] }
  }
  edits.sort((a, b) => a.start - b.start || b.end - a.end)
  let out = ''
  let cursor = 0
  for (const edit of edits) {
    if (edit.start < cursor || edit.end > rawUnit.length) {
      continue
    }
    out += rawUnit.slice(cursor, edit.start) + edit.replacement
    cursor = edit.end
  }
  out += rawUnit.slice(cursor)
  return { canonicalCode: out, anchors: [...anchors] }
}
