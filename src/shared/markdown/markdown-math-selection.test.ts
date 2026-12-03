// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { copyMarkdownMathSelection } from './markdown-math-selection'

afterEach(() => {
  document.body.replaceChildren()
  document.getSelection()?.removeAllRanges()
})

function copyEvent(): {
  defaultPrevented: boolean
  clipboardData: Pick<DataTransfer, 'setData'>
  preventDefault(): void
  written: Map<string, string>
} {
  const written = new Map<string, string>()
  const event = {
    defaultPrevented: false,
    written,
    clipboardData: {
      setData(type: string, value: string) {
        written.set(type, value)
      }
    },
    preventDefault() {
      event.defaultPrevented = true
    }
  }
  return event
}

function select(start: Node, startOffset: number, end: Node, endOffset: number): Selection {
  const range = document.createRange()
  range.setStart(start, startOffset)
  range.setEnd(end, endOffset)
  const selection = document.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  return selection
}

it('clamps an over-dragged message selection to the message text and leaves native copy alone', () => {
  const root = document.createElement('div')
  const message = document.createElement('p')
  message.textContent = 'Hello'
  const meta = document.createElement('div')
  meta.className = 'select-none'
  meta.textContent = '12:00'
  const reply = document.createElement('p')
  reply.textContent = 'Reply'
  root.append(message, meta, reply)
  document.body.append(root)

  const hello = message.firstChild!
  const selection = select(hello, 0, reply, 0)
  const event = copyEvent()
  copyMarkdownMathSelection(event, root)

  const range = selection.getRangeAt(0)
  expect(range.startContainer).toBe(hello)
  expect(range.startOffset).toBe(0)
  expect(range.endContainer).toBe(hello)
  expect(range.endOffset).toBe(5)
  expect(event.defaultPrevented).toBe(false)
  expect(event.written.size).toBe(0)
})

it('keeps the trailing newline inside a selected code block', () => {
  const root = document.createElement('div')
  const pre = document.createElement('pre')
  const code = document.createElement('code')
  const source = document.createTextNode('line 1\n')
  code.append(source)
  pre.append(code)
  const meta = document.createElement('div')
  meta.className = 'select-none'
  meta.textContent = '12:00'
  const reply = document.createElement('p')
  reply.textContent = 'Reply'
  root.append(pre, meta, reply)
  document.body.append(root)

  const selection = select(source, 0, reply, 0)
  const event = copyEvent()
  copyMarkdownMathSelection(event, root)

  const range = selection.getRangeAt(0)
  expect(range.endContainer).toBe(source)
  expect(range.endOffset).toBe(7)
  expect(source.data.slice(0, range.endOffset)).toBe('line 1\n')
  expect(event.defaultPrevented).toBe(false)
})

it('keeps a selected image when the range ends after that image', () => {
  const root = document.createElement('div')
  const caption = document.createElement('p')
  caption.textContent = 'See'
  const image = document.createElement('img')
  image.alt = 'diagram'
  const meta = document.createElement('div')
  meta.className = 'select-none'
  meta.textContent = '12:00'
  const reply = document.createElement('p')
  reply.textContent = 'Reply'
  root.append(caption, image, meta, reply)
  document.body.append(root)

  const selection = select(caption.firstChild!, 0, reply, 0)
  const event = copyEvent()
  copyMarkdownMathSelection(event, root)

  const range = selection.getRangeAt(0)
  expect(range.endContainer).toBe(root)
  expect(range.endOffset).toBe(2)
  expect(range.intersectsNode(image)).toBe(true)
  expect(event.defaultPrevented).toBe(false)
})

it('keeps selected br line breaks while dropping trailing metadata', () => {
  const root = document.createElement('div')
  const paragraph = document.createElement('p')
  const hello = document.createTextNode('Hello')
  const br1 = document.createElement('br')
  const br2 = document.createElement('br')
  paragraph.append(hello, br1, br2)
  const meta = document.createElement('div')
  meta.className = 'select-none'
  meta.textContent = '12:00'
  const reply = document.createElement('p')
  reply.textContent = 'Reply'
  root.append(paragraph, meta, reply)
  document.body.append(root)

  const selection = select(hello, 0, reply, 0)
  const event = copyEvent()
  copyMarkdownMathSelection(event, root)

  const range = selection.getRangeAt(0)
  expect(range.startContainer).toBe(hello)
  expect(range.startOffset).toBe(0)
  expect(range.endContainer).toBe(paragraph)
  expect(range.endOffset).toBe(3)
  expect(range.intersectsNode(br2)).toBe(true)
  expect(event.defaultPrevented).toBe(false)
})

it('copies a selected formula as its TeX source', () => {
  const root = document.createElement('div')
  const paragraph = document.createElement('p')
  const formula = document.createElement('span')
  formula.dataset.mathSource = 'x^2'
  formula.textContent = 'x²'
  paragraph.append(formula)
  root.append(paragraph)
  document.body.append(root)

  select(formula, 0, formula, formula.childNodes.length)
  const event = copyEvent()
  copyMarkdownMathSelection(event, root)

  expect(event.written.get('text/plain')).toBe('x^2')
  expect(event.written.get('text/html')).toBe('')
  expect(event.defaultPrevented).toBe(true)
})
