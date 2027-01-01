import { browserGrabTargetFrame } from '../element-grab/browser-grab-target-frame'
import type { BrowserGrabPayload } from '../element-grab/browser-grab-types'
import { sliceAtGraphemeCodeUnitLimit } from '../../text/surrogate-safe-text-slice'

function compactInlineText(content: string, maxLength = 160): string {
  const normalized = content.replace(/\s+/g, ' ').trim()
  return normalized.length > maxLength
    ? `${sliceAtGraphemeCodeUnitLimit(normalized, maxLength - 3)}...`
    : normalized
}

export function formatSingleGrabPayloadAsText(payload: BrowserGrabPayload): string {
  const lines: string[] = []

  lines.push(`Attached browser context from ${payload.page.sanitizedUrl}`)
  lines.push('')

  lines.push('Selected element:')
  lines.push(payload.target.tagName)
  if (payload.target.accessibility.accessibleName) {
    lines.push(`Accessible name: "${payload.target.accessibility.accessibleName}"`)
  }
  if (payload.target.accessibility.role) {
    lines.push(`Role: ${payload.target.accessibility.role}`)
  }
  const frame = browserGrabTargetFrame(payload)
  if (frame) {
    lines.push(`Frame: ${frame}`)
  }
  lines.push(`Selector: ${payload.target.selector}`)
  if (payload.target.sourceFile) {
    lines.push(`Source: ${payload.target.sourceFile}`)
  }
  if (payload.target.reactComponents) {
    lines.push(`React: ${payload.target.reactComponents}`)
  }
  const { rectViewport } = payload.target
  lines.push(`Dimensions: ${Math.round(rectViewport.width)}x${Math.round(rectViewport.height)}`)
  lines.push('')

  if (payload.target.textSnippet) {
    lines.push('Text content:')
    lines.push(payload.target.textSnippet)
    lines.push('')
  }

  if (payload.nearbyText.length > 0) {
    lines.push('Nearby context:')
    for (const text of payload.nearbyText) {
      lines.push(`- ${text}`)
    }
    lines.push('')
  }

  const styles = payload.target.computedStyles
  const styleLines: string[] = []
  if (styles.display && styles.display !== 'inline') {
    styleLines.push(`display: ${styles.display}`)
  }
  if (styles.position && styles.position !== 'static') {
    styleLines.push(`position: ${styles.position}`)
  }
  if (styles.fontSize) {
    styleLines.push(`font-size: ${styles.fontSize}`)
  }
  if (styles.color) {
    styleLines.push(`color: ${styles.color}`)
  }
  if (styles.backgroundColor && styles.backgroundColor !== 'rgba(0, 0, 0, 0)') {
    styleLines.push(`background: ${styles.backgroundColor}`)
  }
  if (styleLines.length > 0) {
    lines.push('Computed styles:')
    for (const sl of styleLines) {
      lines.push(`  ${sl}`)
    }
    lines.push('')
  }

  if (payload.target.htmlSnippet) {
    lines.push('HTML:')
    lines.push(payload.target.htmlSnippet)
    lines.push('')
  }

  if (payload.ancestorPath.length > 0) {
    lines.push(`Ancestor path: ${payload.ancestorPath.join(' > ')}`)
  }
  if (payload.target.fullPath) {
    lines.push(`Full DOM path: ${payload.target.fullPath}`)
  }

  return lines.join('\n').trimEnd()
}

function formatCuratedInlineStyles(payload: BrowserGrabPayload): string {
  const styles = payload.target.computedStyles
  const parts: string[] = []
  if (styles.display && styles.display !== 'inline') {
    parts.push(`display: ${styles.display}`)
  }
  if (styles.position && styles.position !== 'static') {
    parts.push(`position: ${styles.position}`)
  }
  if (styles.fontSize) {
    parts.push(`font-size: ${styles.fontSize}`)
  }
  if (styles.color) {
    parts.push(`color: ${styles.color}`)
  }
  if (styles.backgroundColor && styles.backgroundColor !== 'rgba(0, 0, 0, 0)') {
    parts.push(`background: ${styles.backgroundColor}`)
  }
  return parts.join('; ')
}

/**
 * Formats one or more selected browser elements for clipboard copy/cut and pasting into agent chat.
 * Single-element selections keep the canonical format; multi-element selections use numbered peer entries.
 */
export function formatGrabPayloadsForClipboard(payloads: readonly BrowserGrabPayload[]): string {
  if (payloads.length === 0) {
    return ''
  }
  if (payloads.length === 1) {
    return formatSingleGrabPayloadAsText(payloads[0])
  }
  const firstUrl = payloads[0].page.sanitizedUrl
  const lines: string[] = [
    `Attached browser context (${payloads.length} elements) from ${firstUrl}`,
    ''
  ]
  payloads.forEach((payload, index) => {
    const { target } = payload
    const label = target.accessibility.accessibleName
      ? `<${target.tagName}> "${compactInlineText(target.accessibility.accessibleName, 60)}"`
      : target.textSnippet
        ? `<${target.tagName}> "${compactInlineText(target.textSnippet, 60)}"`
        : `<${target.tagName}>`
    lines.push(`[${index + 1}] ${label}`)
    if (payload.page.sanitizedUrl !== firstUrl) {
      lines.push(`- URL: ${payload.page.sanitizedUrl}`)
    }
    if (target.accessibility.role) {
      lines.push(`- Role: ${target.accessibility.role}`)
    }
    const frame = browserGrabTargetFrame(payload)
    if (frame) {
      lines.push(`- Frame: ${frame}`)
    }
    lines.push(`- Selector: ${target.selector}`)
    if (target.sourceFile) {
      lines.push(`- Source: ${target.sourceFile}`)
    }
    if (target.reactComponents) {
      lines.push(`- React: ${target.reactComponents}`)
    }
    const { rectViewport } = target
    lines.push(`- Dimensions: ${Math.round(rectViewport.width)}x${Math.round(rectViewport.height)}`)
    if (target.textSnippet) {
      lines.push(`- Text: "${compactInlineText(target.textSnippet)}"`)
    }
    const inlineStyles = formatCuratedInlineStyles(payload)
    if (inlineStyles) {
      lines.push(`- Styles: ${inlineStyles}`)
    }
    if (target.htmlSnippet) {
      lines.push(`- HTML: ${compactInlineText(target.htmlSnippet, 400)}`)
    }
    if (payload.ancestorPath.length > 0) {
      lines.push(`- Ancestor path: ${payload.ancestorPath.join(' > ')}`)
    }
    lines.push('')
  })
  return lines.join('\n').trimEnd()
}
