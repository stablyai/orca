import { BoundedMap } from '../collections/bounded-map'
import { contrastRatio, type Rgba } from '../color/rgba-contrast'
import { MARKDOWN_MATH_KATEX_SETTINGS } from '../markdown/markdown-math-rules'
import { parseTerminalColor } from '../terminal-themes/terminal-title-contrast'

type MathMarkup = { html: string; width: number; height: number }
type MathResolver = (tex: string, size: number) => MathMarkup | null
type DrawnSvg = { svg: string; width: number; height: number }
type RenderOptions = typeof RENDER_OPTIONS & { idPrefix: string; math?: MathResolver }
type KatexOptions = typeof MARKDOWN_MATH_KATEX_SETTINGS & {
  displayMode: boolean
  output: 'mathml'
  throwOnError: boolean
}
// Structural, so mobile and desktop each pass their own copy of pele, DOMPurify and KaTeX.
type Pele = {
  render(source: string, options: RenderOptions): DrawnSvg
  detectType(source: string): string | null
  registered(type: string): boolean
  forgetTextWidths(): void
  // Only `pele/lazy` has it; full `pele` registers every diagram type up front.
  load?(type: string | null): Promise<unknown>
}
type Engine = {
  pele: Pele
  purify: { sanitize(svg: string, config: typeof MERMAID_SVG_SANITIZE_CONFIG): string }
}
type Katex = { renderToString(tex: string, options: KatexOptions): string }
/** Sanitized SVG; throws a PeleError, whose message is safe to show as text, for source it can't draw. */
export type MermaidRenderer = (source: string, idPrefix: string) => DrawnSvg

const RENDER_OPTIONS = {
  // System faces only: an expanded or exported diagram can't load the app's web font.
  fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif",
  fontFamilyMono: "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace",
  // Mermaid 11's bounds: 500 flowchart edges, and 50,000 characters counted after comments were
  // stripped (pele counts the raw source, so allow room for comments).
  maxEdges: 500,
  limit: 100_000,
  images: false
}

// Pele escapes label text, so only our KaTeX MathML labels need HTML inside foreignObject.
export const MERMAID_SVG_SANITIZE_CONFIG = {
  USE_PROFILES: { html: true, svg: true, mathMl: true },
  FORBID_TAGS:
    'style image form input button select textarea datalist option optgroup fieldset legend label output'.split(
      ' '
    ),
  ADD_TAGS: ['foreignobject'],
  HTML_INTEGRATION_POINTS: { foreignobject: true }
}

const hasMath = (source: string): boolean => source.includes('$$')

/** Typesets `$$…$$` labels as MathML, measured off-page so pele can size the node around them. */
function createMathResolver(katex: Katex): MathResolver {
  // Before Chromium 109 (older Android WebViews) MathML lays out as plain text; the TeX reads better.
  if (typeof MathMLElement === 'undefined') {
    return () => null
  }
  const typeset = new BoundedMap<string, MathMarkup | null>({ maxEntries: 500 })
  const probe = document.createElement('div')
  probe.style.cssText =
    'position:absolute;left:-9999px;top:0;visibility:hidden;display:inline-block;white-space:nowrap'
  return (tex, size) => {
    const key = `${size}:${tex}`
    const cached = typeset.get(key)
    if (cached !== undefined) {
      return cached
    }
    let markup: MathMarkup | null = null
    try {
      document.body.append(probe)
      probe.style.fontSize = `${size}px`
      probe.innerHTML = katex.renderToString(tex, {
        ...MARKDOWN_MATH_KATEX_SETTINGS,
        displayMode: true,
        output: 'mathml',
        throwOnError: true
      })
      const expression = probe.querySelector('math')
      // The annotation repeats the TeX; some engines render it as visible text.
      expression?.querySelector('annotation')?.remove()
      if (expression) {
        const { width, height } = expression.getBoundingClientRect()
        markup = { html: expression.outerHTML, width, height }
      }
    } catch {
      // TeX KaTeX can't parse stays as its source text.
    } finally {
      probe.remove()
      probe.replaceChildren()
    }
    typeset.set(key, markup)
    return markup
  }
}

export type MermaidRendererStore = ReturnType<typeof createMermaidRendererStore>

/** Loads the renderer once per window, so every later diagram draws synchronously in its first render. */
export function createMermaidRendererStore(
  loadEngine: () => Promise<Engine>,
  loadKatex: () => Promise<Katex>
) {
  let pele: Pele | null = null
  // Each renderer stays the same once built, so components can memoize on it.
  let plain: MermaidRenderer | null = null
  let withMath: MermaidRenderer | null = null
  let draws = 0
  let enginePromise: Promise<Engine> | null = null
  const loads = new Map<string, Promise<void>>()
  const listeners = new Set<() => void>()
  // React reads the snapshot on every render; detecting the type preprocesses the whole source.
  const readCache = new BoundedMap<string, MermaidRenderer | null>({
    maxEntries: 500,
    maxBytes: 4 * 1024 * 1024,
    sizeOf: (_, source) => 64 + 2 * source.length
  })
  const notify = (): void => {
    readCache.clear()
    listeners.forEach((listener) => listener())
  }

  // A failed chunk load may succeed on the next diagram, so neither keeps a rejection.
  function loadOnce(key: string, start: () => Promise<void>): Promise<void> {
    let promise = loads.get(key)
    if (!promise) {
      promise = start()
      promise.catch(() => loads.delete(key))
      loads.set(key, promise)
    }
    return promise
  }

  function loadEngineOnce(): Promise<Engine> {
    enginePromise ??= loadEngine().then(
      (loaded) => {
        pele = loaded.pele
        plain = renderer(loaded, null)
        notify()
        return loaded
      },
      (error: unknown) => {
        enginePromise = null
        throw error
      }
    )
    return enginePromise
  }

  function diagramType(core: Pele, source: string): string | null {
    try {
      return core.detectType(source)
    } catch {
      return null // Malformed front matter: render reports it.
    }
  }

  const renderer =
    ({ pele: core, purify }: Engine, math: MathResolver | null): MermaidRenderer =>
    (source, idPrefix) => {
      // Pele caches label widths per font forever and a diagram can set any size; forget them now and then.
      draws += 1
      if (draws % 500 === 0) {
        core.forgetTextWidths()
      }
      const { svg, width, height } = core.render(source, {
        ...RENDER_OPTIONS,
        idPrefix,
        ...(math ? { math } : {})
      })
      // Pele escapes labels and filters links; sanitize anyway as defence in depth.
      return { svg: purify.sanitize(svg, MERMAID_SVG_SANITIZE_CONFIG), width, height }
    }

  return {
    /** For useSyncExternalStore: notifies once per part of the renderer that finishes loading. */
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    read: (source: string): MermaidRenderer | null => {
      if (!pele) {
        return null
      }
      const cached = readCache.get(source)
      if (cached !== undefined) {
        return cached
      }
      const type = pele.load ? diagramType(pele, source) : null
      // An unknown type renders at once, so its error shows.
      const ready = type && !pele.registered(type) ? null : hasMath(source) ? withMath : plain
      readCache.set(source, ready)
      return ready
    },
    load: async (source: string): Promise<void> => {
      const engine = await loadEngineOnce()
      const core = engine.pele
      const type = core.load ? diagramType(core, source) : null
      await Promise.all([
        // Each diagram type is its own small chunk, so a chat of flowcharts loads only the flowchart code.
        core.load &&
          loadOnce(`type:${type}`, async () => {
            await core.load?.(type)
            notify()
          }),
        hasMath(source) &&
          loadOnce('math', () =>
            // Without KaTeX (a missing chunk), math labels draw as their TeX until reload.
            loadKatex()
              .then(createMathResolver, () => null)
              .then((math) => {
                withMath = renderer(engine, math)
                notify()
              })
          )
      ])
    }
  }
}

/** Whether a drawn diagram has label colours its author set, the only ones `readableMermaidLabels` changes. */
export function mermaidSvgHasAuthoredLabelColors(svg: string): boolean {
  return /<(?:text|tspan)\b[^>]*\sstyle="[^"]*fill:/.test(svg)
}

const READABLE_LABEL_CONTRAST = 3
const WHITE: Rgba = [255, 255, 255, 1]
const BLACK: Rgba = [0, 0, 0, 1]

// Authors pick label colours for a light theme, so `color:#000` vanishes on a dark-mode node; swap such a
// label to pele's on-light or on-dark text colour. Rerun on theme change: the authored colour is kept.
export function readableMermaidLabels(svg: SVGSVGElement): void {
  for (const label of svg.querySelectorAll<SVGElement>(
    'text[style*="fill"], tspan[style*="fill"]'
  )) {
    const authored = (label.dataset.authoredFill ??= label.style.fill)
    label.style.fill = authored
    const shape = label
      .closest('.pele-node, .pele-cluster, .pele-edge-label')
      ?.querySelector('rect, polygon, path, circle, ellipse')
    const fill = shape ? parseTerminalColor(getComputedStyle(shape).fill) : null
    const text = parseTerminalColor(getComputedStyle(label).fill)
    if (!fill || !text || contrastRatio(text, fill) >= READABLE_LABEL_CONTRAST) {
      continue
    }
    label.style.fill =
      contrastRatio(fill, WHITE) > contrastRatio(fill, BLACK)
        ? 'var(--pele-fg-on-dark, #ffffff)'
        : 'var(--pele-fg-on-light, #1f1f1f)'
  }
}

const PELE_COLOR_VARIABLES = [
  ...'bg fg fg-on-light fg-on-dark muted line surface surface-alt border accent critical'.split(
    ' '
  ),
  ...Array.from({ length: 8 }, (_, index) => `series-${index + 1}`)
].map((name) => `--pele-${name}`)

/** Pins the diagram's current colours onto `target` (a copy of `svg`), for a document or image that can't inherit them. */
export function pinMermaidColors(svg: SVGSVGElement, target: SVGElement = svg): string {
  const computed = getComputedStyle(svg)
  for (const name of PELE_COLOR_VARIABLES) {
    const value = computed.getPropertyValue(name).trim()
    if (value) {
      target.style.setProperty(name, value)
    }
  }
  return computed.getPropertyValue('--pele-bg').trim()
}

/** A drawn diagram as standalone SVG markup with its current colours, for the image viewer. */
export function standaloneMermaidSvg(svg: SVGSVGElement): { svg: string; background: string } {
  const element = svg.cloneNode(true)
  const background = element instanceof SVGElement ? pinMermaidColors(svg, element) : ''
  return { svg: new XMLSerializer().serializeToString(element), background }
}
