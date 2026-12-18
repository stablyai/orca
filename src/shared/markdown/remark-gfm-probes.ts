import type { ConstructRecord } from 'micromark-util-types'
import remarkParse from 'remark-parse'
import { unified, type Processor } from 'unified'

const literalLinks = new Set(['emailAutolink', 'protocolAutolink', 'wwwAutolink'])
const tables = new Set(['table'])

// Keep unfamiliar or mixed entries intact when an extension adds syntax.
function withoutProbes(record: ConstructRecord | undefined, names: ReadonlySet<string>) {
  if (!record) {
    return record
  }
  const kept: ConstructRecord = {}
  for (const key in record) {
    const entry = record[key]
    if (!Array.isArray(entry) || !entry.every(({ name }) => name && names.has(name))) {
      kept[key] = entry
    }
  }
  return kept
}

function withoutLiteralLinks(processor: Processor, keepTables: boolean) {
  const { settings, micromarkExtensions, fromMarkdownExtensions } = processor.data()
  return unified()
    .use(remarkParse)
    .data({
      settings,
      fromMarkdownExtensions,
      micromarkExtensions: micromarkExtensions?.map((extension) => ({
        ...extension,
        text: withoutProbes(extension.text, literalLinks),
        flow: keepTables ? extension.flow : withoutProbes(extension.flow, tables)
      }))
    })
    .freeze().parser
}

// GFM tries an email at every word and walks back to an unmatched '[' on each attempt.
export function remarkSkipImpossibleGfm(this: Processor): void {
  const parse = this.parser
  if (!parse) {
    return
  }
  let withTables: Processor['parser']
  let prose: Processor['parser']
  this.parser = (source, file) => {
    if (source.length < 128 || /@|https?:|www\./i.test(source)) {
      return parse(source, file)
    }
    // A table delimiter row needs a pipe or alignment colon, even for a single column.
    if (/[|:]/.test(source)) {
      withTables ??= withoutLiteralLinks(this, true) ?? parse
      return withTables(source, file)
    }
    prose ??= withoutLiteralLinks(this, false) ?? parse
    return prose(source, file)
  }
}
