import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type { Nodes } from 'mdast'

const parser = unified().use(remarkParse).use(remarkGfm)

// Each becomes one spoken sentence; lists and quotes are read through their paragraphs. Nothing else
// is spoken, so code blocks, tables, HTML and math are never read.
const SENTENCE_BLOCKS = new Set(['paragraph', 'heading'])
const ENDS_SENTENCE = /[.!?…:;。！？]$/u

// Inline images, math and footnote references have no text, so they read as nothing.
function inlineText(node: Nodes): string {
  if (node.type === 'text' || node.type === 'inlineCode') {
    return node.value
  }
  if (node.type === 'break') {
    return ' '
  }
  if (node.type === 'link') {
    const words = node.children.map(inlineText).join('')
    // A bare URL is noise read aloud; the chat keeps it.
    return words === node.url || /^[a-z]+:\/\//i.test(words) ? '' : words
  }
  return 'children' in node ? node.children.map((child) => inlineText(child)).join('') : ''
}

function collectSentences(node: Nodes, out: string[]): void {
  // A footnote's paragraphs belong to the reference, which is not read.
  if (node.type === 'footnoteDefinition') {
    return
  }
  if (SENTENCE_BLOCKS.has(node.type)) {
    const text = inlineText(node).replace(/\s+/g, ' ').trim()
    if (text) {
      out.push(ENDS_SENTENCE.test(text) ? text : `${text}.`)
    }
    return
  }
  if ('children' in node) {
    for (const child of node.children) {
      collectSentences(child, out)
    }
  }
}

/** What a voice call says for a markdown reply: its prose, one sentence per block, without code, tables, images or URLs. */
export function voiceCallSpokenText(markdown: string): string {
  const sentences: string[] = []
  collectSentences(parser.parse(markdown), sentences)
  return sentences.join(' ')
}

// Japanese and Chinese run without spaces; cut between code points so no character is halved.
function splitLongWord(word: string, maxLength: number): string[] {
  if (word.length <= maxLength) {
    return [word]
  }
  const points = Array.from(word)
  const pieces: string[] = []
  for (let start = 0; start < points.length; start += maxLength) {
    pieces.push(points.slice(start, start + maxLength).join(''))
  }
  return pieces
}

/**
 * Splits spoken text at sentence ends into pieces no longer than `maxLength`, since engines cut long
 * utterances short. `pack` joins short sentences into one piece; without it each sentence is its own,
 * so a pause can resume at the sentence it stopped in.
 */
export function voiceCallSpeechChunks(text: string, maxLength = 220, pack = true): string[] {
  // A sentence ends at . ! ? or … followed by a space or the end, so "parser.ts" and "2.5" stay whole.
  // CJK full stops need no space after them.
  const sentences = text.match(/[\s\S]+?(?:[.!?…]+(?=\s|$)|[。！？]+|$)\s*/gu) ?? []
  const chunks: string[] = []
  let current = ''
  for (const sentence of sentences) {
    if (current && (!pack || current.length + sentence.length > maxLength)) {
      chunks.push(current.trim())
      current = ''
    }
    if (sentence.length > maxLength) {
      for (const word of sentence.split(/\s+/).flatMap((long) => splitLongWord(long, maxLength))) {
        if (current && current.trimEnd().length + word.length + 1 > maxLength) {
          chunks.push(current.trim())
          current = ''
        }
        current += `${word} `
      }
    } else {
      current += sentence
    }
  }
  if (current.trim()) {
    chunks.push(current.trim())
  }
  return chunks
}
