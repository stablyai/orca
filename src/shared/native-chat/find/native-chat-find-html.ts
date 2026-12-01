import type { Construct } from 'micromark-util-types'
import type { Processor } from 'unified'

/** Micromark otherwise rescans to EOF from every unterminated inline HTML opener. */
export function remarkBoundFindHtml(this: Processor): void {
  const parse = this.parser!
  let source = ''
  const closers = new Map([
    ['<!--', '-->'],
    ['<?', '?>'],
    ['<', '>']
  ])
  let exhausted: [string, number][] = []
  const literal: Construct = {
    tokenize(effects, ok, nok) {
      const at = this.now().offset
      return (code) => {
        if (!exhausted.some(([opener, end]) => at > end && source.startsWith(opener, at))) {
          return nok(code)
        }
        effects.enter('data')
        effects.consume(code)
        effects.exit('data')
        return ok
      }
    }
  }
  const data = this.data()
  ;(data.micromarkExtensions ??= []).push({ text: { 60: literal } })
  this.parser = (input, file) => {
    source = input.startsWith('\ufeff') ? input.slice(1) : input
    exhausted = Array.from(closers, ([opener, closer]) => [opener, source.lastIndexOf(closer)])
    try {
      return parse(input, file)
    } finally {
      source = ''
    }
  }
}
type HtmlNode = { type: string; value?: string; children?: HtmlNode[] }

export function remarkStripFindHtmlComments() {
  const strip = (node: HtmlNode): void => {
    if (node.type === 'html' && node.value?.startsWith('<!--')) {
      node.value = node.value.replace(/^<!--(?:-?>|[\s\S]*?(?:--!?>|$))/, '<!---->')
    }
    node.children?.forEach(strip)
  }
  return strip
}
