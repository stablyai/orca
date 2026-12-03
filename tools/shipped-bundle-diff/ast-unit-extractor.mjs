import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import esbuild from 'esbuild'
import { canonicalizeUnitAst } from './ast-canonicalizer.mjs'
import { isMangledName, isRelativeSpecifier } from './identifier-sets.mjs'
import { collectFileBindings, extractRequireSpecifier } from './scope-bindings.mjs'
import { createCommentRegionResolver, createSourcemapResolver } from './sourcemap-attribution.mjs'

const require = createRequire(import.meta.url)
const oxcParser = require('oxc-parser')

function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}

function parseJs(filename, code) {
  const modResult = oxcParser.parseSync(filename, code, { sourceType: 'module' })
  if (modResult.errors.length === 0) {
    return { program: modResult.program, sourceType: 'module' }
  }
  const scriptResult = oxcParser.parseSync(filename, code, { sourceType: 'script' })
  if (scriptResult.errors.length === 0) {
    return { program: scriptResult.program, sourceType: 'script' }
  }
  return { program: modResult.program, sourceType: 'module' }
}

/** Detect Rolldown CJS chunk export table boilerplate (`Object.defineProperty(exports, "<short>", ...)`). */
function isMinifiedCjsExportExpr(expr) {
  if (!expr) {
    return false
  }
  if (expr.type === 'SequenceExpression') {
    return expr.expressions.length > 0 && expr.expressions.every(isMinifiedCjsExportExpr)
  }
  if (
    expr.type === 'CallExpression' &&
    expr.callee?.type === 'MemberExpression' &&
    !expr.callee.computed &&
    expr.callee.object?.type === 'Identifier' &&
    expr.callee.object.name === 'Object' &&
    expr.callee.property?.type === 'Identifier' &&
    expr.callee.property.name === 'defineProperty' &&
    expr.arguments?.length >= 2 &&
    expr.arguments[0]?.type === 'Identifier' &&
    expr.arguments[0].name === 'exports' &&
    expr.arguments[1]?.type === 'Literal' &&
    typeof expr.arguments[1].value === 'string' &&
    isMangledName(expr.arguments[1].value)
  ) {
    return true
  }
  if (
    expr.type === 'AssignmentExpression' &&
    expr.operator === '=' &&
    expr.left?.type === 'MemberExpression' &&
    !expr.left.computed &&
    expr.left.object?.type === 'Identifier' &&
    expr.left.object.name === 'exports' &&
    expr.left.property?.type === 'Identifier' &&
    isMangledName(expr.left.property.name)
  ) {
    return true
  }
  return false
}

function isMinifiedCjsExportStatement(stmt) {
  return stmt.type === 'ExpressionStatement' && isMinifiedCjsExportExpr(stmt.expression)
}

function buildUnitLabel({ sourceFile, chunk, kind, declaredName, anchors }) {
  const location = sourceFile ?? chunk
  const readableName = declaredName && !isMangledName(declaredName) ? declaredName : null
  const topAnchors = anchors.filter((a) => a !== readableName).slice(0, 4)
  if (readableName && topAnchors.length > 0) {
    return `${location} :: ${readableName} [${topAnchors.join(', ')}]`
  }
  if (readableName) {
    return `${location} :: ${readableName}`
  }
  if (topAnchors.length > 0) {
    return `${location} :: (${kind}) [${topAnchors.join(', ')}]`
  }
  return `${location} :: (${kind})`
}

function attributeRawStatements(file) {
  if (!file.rawText) {
    return null
  }
  let resolver = null
  if (file.mapPath) {
    resolver = createSourcemapResolver(file.mapPath, file.rawText)
  } else if (file.target === 'preload') {
    resolver = createCommentRegionResolver(file.rawText)
  }
  if (!resolver) {
    return null
  }
  const { program } = parseJs(file.relPath, file.rawText)
  const sources = []
  for (const stmt of program.body) {
    if (stmt.type === 'VariableDeclaration') {
      for (const decl of stmt.declarations ?? []) {
        sources.push(resolver.resolveSpan(decl.start, decl.end))
      }
    } else {
      sources.push(resolver.resolveSpan(stmt.start, stmt.end))
    }
  }
  return sources
}

/**
 * Format a changed/unmatched JS chunk with esbuild, parse with oxc-parser, split into top-level
 * AST units (functions, classes, variable declarators, statements), and canonicalize minified bindings.
 */
export function extractAstUnits(file) {
  const preserveReadableLocals = file.target === 'preload'
  const rawAttributions = attributeRawStatements(file)

  let formattedCode
  try {
    formattedCode = esbuild.transformSync(file.normalizedText, {
      loader: 'js',
      minify: false,
      charset: 'ascii'
    }).code
  } catch {
    formattedCode = file.normalizedText
  }

  const { program } = parseJs(file.canonicalPath, formattedCode)
  const fileBindings = collectFileBindings(program)

  const units = []
  let attrIndex = 0
  const nextSource = () => {
    const src =
      rawAttributions && attrIndex < rawAttributions.length ? rawAttributions[attrIndex] : null
    attrIndex += 1
    return src
  }

  for (const stmt of program.body) {
    if (stmt.type === 'ImportDeclaration') {
      const sourceFile = nextSource()
      const spec = stmt.source?.value
      if (typeof spec === 'string' && !isRelativeSpecifier(spec)) {
        const importedNames = (stmt.specifiers ?? [])
          .map((s) => {
            if (s.type === 'ImportDefaultSpecifier') {
              return 'default'
            }
            if (s.type === 'ImportNamespaceSpecifier') {
              return '*'
            }
            return s.imported?.name ?? s.imported?.value ?? 'default'
          })
          .sort()
        const canonicalCode = `import { ${importedNames.join(', ')} } from ${JSON.stringify(spec)};`
        units.push({
          chunk: file.canonicalPath,
          rawRelPath: file.relPath,
          sourceFile,
          kind: 'external-import',
          declaredName: spec,
          label: `${sourceFile ?? file.canonicalPath} :: import ${spec}`,
          rawBytes: stmt.end - stmt.start,
          canonicalCode,
          canonicalHash: sha256(canonicalCode),
          anchors: [spec, ...importedNames.filter((n) => n.length >= 4)]
        })
      }
      continue
    }

    if (stmt.type === 'ExportNamedDeclaration' && !stmt.declaration) {
      nextSource()
      continue
    }

    if (stmt.type === 'VariableDeclaration') {
      const kindKeyword = stmt.kind ?? 'var'
      for (const decl of stmt.declarations ?? []) {
        const sourceFile = nextSource()
        const declaredName = decl.id?.type === 'Identifier' ? decl.id.name : null
        if (declaredName && fileBindings.internalChunks.has(declaredName)) {
          continue
        }
        if (!decl.init) {
          continue
        }
        if (declaredName === '__vite__mapDeps') {
          continue
        }
        if (declaredName && fileBindings.externalImports.has(declaredName)) {
          const reqSpec = extractRequireSpecifier(decl.init)
          if (reqSpec) {
            const canonicalCode = `require(${JSON.stringify(reqSpec)});`
            units.push({
              chunk: file.canonicalPath,
              rawRelPath: file.relPath,
              sourceFile,
              kind: 'external-import',
              declaredName: reqSpec,
              label: `${sourceFile ?? file.canonicalPath} :: require(${JSON.stringify(reqSpec)})`,
              rawBytes: decl.end - decl.start,
              canonicalCode,
              canonicalHash: sha256(canonicalCode),
              anchors: [reqSpec]
            })
            continue
          }
        }
        const { canonicalCode: declCanonical, anchors } = canonicalizeUnitAst(
          decl,
          formattedCode,
          decl.start,
          fileBindings,
          { preserveReadableLocals, selfBindingName: declaredName }
        )
        const canonicalCode = `${kindKeyword} ${declCanonical};`
        units.push({
          chunk: file.canonicalPath,
          rawRelPath: file.relPath,
          sourceFile,
          kind: 'var',
          declaredName,
          label: buildUnitLabel({
            sourceFile,
            chunk: file.canonicalPath,
            kind: 'var',
            declaredName,
            anchors
          }),
          rawBytes: decl.end - decl.start,
          canonicalCode,
          canonicalHash: sha256(canonicalCode),
          anchors
        })
      }
      continue
    }

    const sourceFile = nextSource()
    if (isMinifiedCjsExportStatement(stmt)) {
      continue
    }
    const targetNode =
      stmt.type === 'ExportNamedDeclaration' && stmt.declaration ? stmt.declaration : stmt
    const kind =
      targetNode.type === 'FunctionDeclaration'
        ? 'function'
        : targetNode.type === 'ClassDeclaration'
          ? 'class'
          : 'statement'
    const declaredName = targetNode.id?.type === 'Identifier' ? targetNode.id.name : null
    const { canonicalCode, anchors } = canonicalizeUnitAst(
      targetNode,
      formattedCode,
      targetNode.start,
      fileBindings,
      { preserveReadableLocals, selfBindingName: declaredName }
    )
    units.push({
      chunk: file.canonicalPath,
      rawRelPath: file.relPath,
      sourceFile,
      kind,
      declaredName,
      label: buildUnitLabel({ sourceFile, chunk: file.canonicalPath, kind, declaredName, anchors }),
      rawBytes: targetNode.end - targetNode.start,
      canonicalCode,
      canonicalHash: sha256(canonicalCode),
      anchors
    })
  }

  return units
}
