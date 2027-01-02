import { browserGrabTargetFrame } from '../element-grab/browser-grab-target-frame'
import {
  getBrowserAnnotationPayloads,
  type BrowserGrabComputedStyles,
  type BrowserGrabPayload,
  type BrowserPageAnnotation
} from '../element-grab/browser-grab-types'
import { isWindowsAbsolutePathLike } from '../../file-access/cross-platform-path'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { isWhitespaceCode } from '../../text/whitespace-code'

function formatPageHeading(payload: BrowserGrabPayload): string {
  // Document previews report a file path; `C:\` would otherwise parse as a URL scheme.
  if (isWindowsAbsolutePathLike(payload.page.sanitizedUrl)) {
    return payload.page.sanitizedUrl
  }
  try {
    const url = new URL(payload.page.sanitizedUrl)
    return `${url.pathname}${url.search}`
  } catch {
    return payload.page.sanitizedUrl || 'current page'
  }
}

function annotationElementLabel(payload: BrowserGrabPayload): string {
  const react = payload.target.reactComponents
  const accessibleName = payload.target.accessibility.accessibleName
  const base = accessibleName
    ? `${payload.target.tagName} "${inlineText(accessibleName)}"`
    : payload.target.textSnippet
      ? `${payload.target.tagName} "${inlineText(payload.target.textSnippet, 60)}"`
      : payload.target.tagName
  return react ? `${inlineText(react)} ${base}` : base
}

const BROWSER_ANNOTATION_INLINE_TEXT_MAX_LENGTH = 2048

function inlineText(
  content: string,
  maxLength = BROWSER_ANNOTATION_INLINE_TEXT_MAX_LENGTH
): string {
  // Bound scanning as well as retained text: page-controlled DOM snippets may be paste-sized.
  let normalized = ''
  let pendingSpace = false
  for (let index = 0; index < content.length && normalized.length < maxLength;) {
    const code = content.charCodeAt(index)
    if (isWhitespaceCode(code)) {
      if (code === 13 && content.charCodeAt(index + 1) === 10) {
        index += 1
      }
      pendingSpace = normalized.length > 0
      index += 1
      continue
    }

    const codePoint = content.codePointAt(index)
    if (codePoint === undefined) {
      break
    }
    const char = String.fromCodePoint(codePoint)
    const extraSpaceLength = pendingSpace ? 1 : 0
    if (normalized.length + extraSpaceLength + char.length > maxLength) {
      break
    }
    if (pendingSpace) {
      normalized += ' '
      pendingSpace = false
    }
    normalized += char
    index += char.length
  }
  return normalized
}

function formatStyles(styles: BrowserGrabComputedStyles): string[] {
  const lines: string[] = []
  const entries: [string, string][] = [
    ['display', styles.display],
    ['position', styles.position],
    ['width', styles.width],
    ['height', styles.height],
    ['margin', styles.margin],
    ['padding', styles.padding],
    ['color', styles.color],
    ['background', styles.backgroundColor],
    ['border', styles.border],
    ['border-radius', styles.borderRadius],
    ['font-family', styles.fontFamily],
    ['font-size', styles.fontSize],
    ['font-weight', styles.fontWeight],
    ['line-height', styles.lineHeight],
    ['text-align', styles.textAlign],
    ['z-index', styles.zIndex]
  ]
  for (const [name, value] of entries) {
    if (!value || value === 'auto' || value === 'normal') {
      continue
    }
    if (name === 'position' && value === 'static') {
      continue
    }
    if (name === 'display' && value === 'inline') {
      continue
    }
    if (name === 'background' && value === 'rgba(0, 0, 0, 0)') {
      continue
    }
    lines.push(`- ${name}: ${value}`)
  }
  return lines
}

// Scan fence lengths without a spread into Math.max; page-controlled HTML may contain arbitrarily many runs.
function maxBacktickRunLength(content: string, floor: number): number {
  let maxRun = floor
  let currentRun = 0

  for (let index = 0; index < content.length; index += 1) {
    if (content.charCodeAt(index) !== 96) {
      currentRun = 0
      continue
    }

    currentRun += 1
    if (currentRun > maxRun) {
      maxRun = currentRun
    }
  }
  return maxRun
}

function fence(language: string, content: string): string[] {
  const maxRun = maxBacktickRunLength(content, 3)
  const marker = '`'.repeat(maxRun + 1)
  return [`${marker}${language}`, content, marker]
}

function inlineCode(content: string): string {
  const maxRun = maxBacktickRunLength(content, 0)
  const marker = '`'.repeat(maxRun + 1)
  const padding = content.startsWith('`') || content.endsWith('`') ? ' ' : ''
  return `${marker}${padding}${content}${padding}${marker}`
}

// Diagnostics (tab id, layout, styles, DOM, HTML) are for layout debugging; agents locate and edit from the rest.
export function formatBrowserAnnotationsAsMarkdown(
  annotations: BrowserPageAnnotation[],
  { includeDiagnostics = false }: { includeDiagnostics?: boolean } = {}
): string {
  if (annotations.length === 0) {
    return ''
  }

  const firstAnnotation = annotations[0]
  const first = firstAnnotation.payload
  const groups = new Map<string, { annotation: BrowserPageAnnotation; index: number }[]>()
  annotations.forEach((annotation, index) => {
    const url = annotation.payload.page.sanitizedUrl
    const entries = groups.get(url) ?? []
    entries.push({ annotation, index })
    groups.set(url, entries)
  })
  const mixedPages = groups.size > 1
  const lines: string[] = mixedPages
    ? ['## Design Feedback across pages', '']
    : [
        `## Design Feedback: ${formatPageHeading(first)}`,
        '',
        `**URL:** ${first.page.sanitizedUrl}`,
        ...(includeDiagnostics
          ? [
              `**Browser tab id:** ${firstAnnotation.browserPageId}`,
              `**Viewport:** ${first.page.viewportWidth}x${first.page.viewportHeight}`
            ]
          : []),
        ''
      ]

  for (const [url, entries] of groups) {
    if (mixedPages) {
      lines.push(
        `## Design Feedback: ${inlineText(formatPageHeading(entries[0].annotation.payload))}`
      )
      lines.push('', `**URL:** ${inlineCode(inlineText(url))}`, '')
    }
    entries.forEach(({ annotation, index }) => {
      const payloads = getBrowserAnnotationPayloads(annotation)
      const { payload } = annotation

      if (payloads.length === 1) {
        const { target } = payload
        const frame = browserGrabTargetFrame(payload)
        lines.push(`### ${index + 1}. ${annotationElementLabel(payload)}`)
        if (mixedPages && includeDiagnostics) {
          lines.push(`**Browser tab id:** ${inlineCode(inlineText(annotation.browserPageId))}`)
          lines.push(`**Viewport:** ${payload.page.viewportWidth}x${payload.page.viewportHeight}`)
        }
        lines.push(`**Intent:** ${annotation.intent}`)
        if (frame) {
          lines.push(`**Frame:** ${inlineCode(frame)}`)
        }
        lines.push(`**Selector:** ${inlineCode(target.selector)}`)
        if (target.sourceFile) {
          lines.push(`**Source:** ${inlineText(target.sourceFile)}`)
        }
        if (target.selectedText) {
          lines.push(`**Selected text:** "${inlineText(target.selectedText)}"`)
        } else if (target.textSnippet) {
          lines.push(`**Text:** "${inlineText(target.textSnippet)}"`)
        }
        if (includeDiagnostics) {
          lines.push(...formatDiagnostics(payload))
        }
      } else {
        lines.push(`### ${index + 1}. ${payloads.length} selected elements`)
        if (mixedPages && includeDiagnostics) {
          lines.push(`**Browser tab id:** ${inlineCode(inlineText(annotation.browserPageId))}`)
          lines.push(`**Viewport:** ${payload.page.viewportWidth}x${payload.page.viewportHeight}`)
        }
        lines.push(`**Intent:** ${annotation.intent}`)
        lines.push('**Elements:**')
        payloads.forEach((item, itemIndex) => {
          const { target } = item
          const frame = browserGrabTargetFrame(item)
          const details: string[] = [
            ...(frame ? [`Frame: ${inlineCode(frame)}`] : []),
            `Selector: ${inlineCode(target.selector)}`
          ]
          if (target.sourceFile) {
            details.push(`Source: ${inlineText(target.sourceFile)}`)
          }
          if (target.selectedText) {
            details.push(`Selected text: "${inlineText(target.selectedText)}"`)
          } else if (target.textSnippet) {
            details.push(`Text: "${inlineText(target.textSnippet)}"`)
          }
          lines.push(
            `- **[${itemIndex + 1}]** ${annotationElementLabel(item)} — ${details.join(' | ')}`
          )
          if (includeDiagnostics) {
            lines.push(...formatDiagnostics(item))
          }
        })
      }
      const feedback = sliceAtCodeUnitLimit(
        annotation.comment,
        BROWSER_ANNOTATION_INLINE_TEXT_MAX_LENGTH
      ).trim()
      if (/[\r\n]/.test(feedback)) {
        lines.push('**Feedback:**', ...fence('text', feedback))
      } else {
        lines.push(`**Feedback:** ${inlineText(feedback)}`)
      }
      if (annotation.imagePaths?.length) {
        lines.push('**Images (open these files):**')
        for (const imagePath of annotation.imagePaths) {
          lines.push(`- ${inlineCode(imagePath)}`)
        }
      }
      lines.push('')
    })
  }

  return lines.join('\n').trimEnd()
}

function formatDiagnostics(payload: BrowserGrabPayload): string[] {
  const { target } = payload
  const rect = target.rectViewport
  const lines: string[] = []
  if (target.elementPath) {
    lines.push(`**Location:** ${inlineCode(target.elementPath)}`)
  }
  if (target.reactComponents) {
    lines.push(`**React:** ${inlineText(target.reactComponents)}`)
  }
  lines.push(
    `**Bounds:** x=${Math.round(rect.x)}, y=${Math.round(rect.y)}, ${Math.round(rect.width)}x${Math.round(rect.height)}`
  )
  if (target.cssClasses) {
    lines.push(`**Classes:** ${inlineCode(target.cssClasses)}`)
  }
  if (payload.nearbyText.length > 0) {
    lines.push('**Nearby text:**')
    for (const text of payload.nearbyText) {
      lines.push(`- ${inlineText(text)}`)
    }
  }
  if (target.nearbyElements?.length) {
    lines.push('**Nearby elements:**')
    for (const element of target.nearbyElements) {
      lines.push(`- ${inlineText(element)}`)
    }
  }
  const styleLines = formatStyles(target.computedStyles)
  if (styleLines.length > 0) {
    lines.push('**Computed styles:**')
    lines.push(...styleLines)
  }
  if (target.fullPath) {
    lines.push(`**Full DOM path:** ${inlineCode(target.fullPath)}`)
  }
  if (target.htmlSnippet) {
    lines.push('**HTML:**')
    lines.push(...fence('html', target.htmlSnippet))
  }
  return lines
}
