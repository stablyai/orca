import { describe, expect, it } from 'vitest'
import {
  applyMarkdownTextEdit,
  markdownKeyEdit,
  markdownReturnEdit,
  type MarkdownKey
} from './native-chat-markdown-line-edits'
import { parsedStructure } from './native-chat-markdown-tree'

// `«` and `»` mark a selection, `|` a caret; the result is written the same way, or null.
const key = (name: MarkdownKey, shift: boolean) => (marked: string) => {
  const caret = marked.indexOf('|')
  const start = caret === -1 ? marked.indexOf('«') : caret
  const end = caret === -1 ? marked.indexOf('»') - 1 : caret
  const text = marked.replace(/[|«»]/g, '')
  const edit = markdownKeyEdit(text, start, end, name, shift, parsedStructure)
  if (!edit) {
    return null
  }
  const next = applyMarkdownTextEdit(text, edit)
  const { start: from, end: to } = edit.selection
  const marks = from === to ? ['|', ''] : ['«', '»']
  return `${next.slice(0, from)}${marks[0]}${next.slice(from, to)}${marks[1]}${next.slice(to)}`
}
const enter = key('Enter', false)
const lineBreak = key('Enter', true)
const tab = key('Tab', false)
const shiftTab = key('Tab', true)
const arrowDown = key('ArrowDown', false)
const arrowRight = key('ArrowRight', false)
const shiftArrowDown = key('ArrowDown', true)

describe('markdown line edits', () => {
  it('keeps a phone Return plain after a lone tag, which may open HTML', () => {
    expect(markdownReturnEdit('<custom>\n>', '<custom>\n>\n', 10)).toBeNull()
  })

  it('keeps a phone Return plain where the line-by-line reading is in doubt', () => {
    expect(markdownReturnEdit('<!--\n- a', '<!--\n- a\n', 9)).toBeNull()
    expect(markdownReturnEdit('`x\n| a |', '`x\n| a |\n', 8)).toBeNull()
  })

  it('reads a phone Return as Shift+Enter, from either caret order', () => {
    expect(markdownReturnEdit('- a', '- a\n', 3)).toEqual({ text: '- a\n- ', caret: 6 })
    expect(markdownReturnEdit('- a', '- a\n', 4)).toEqual({ text: '- a\n- ', caret: 6 })
    expect(markdownReturnEdit('```\nx\n\n', '```\nx\n\n\n', 8)).toEqual({
      text: '```\nx\n```\n',
      caret: 10
    })
    expect(markdownReturnEdit('a', 'a\n', 1)).toBeNull()
    expect(markdownReturnEdit('- a', '- ab', 3)).toBeNull()
    expect(markdownReturnEdit('- a\n\nz', '- a\nz', 4)).toBeNull()
  })

  it('keeps Enter inside a fenced code block, with the line indent', () => {
    expect(enter('\n```ts|')).toBe('\n```ts\n|')
    expect(enter('```\n  return 1|\n```')).toBe('```\n  return 1\n  |\n```')
    expect(enter('~~~~\na\n```|')).toBe('~~~~\na\n```\n|')
    // A closing fence has ended the block, so Enter sends from it.
    expect(enter('```\na\n```|')).toBeNull()
    expect(enter('```\na\n```\nsend me|')).toBeNull()
    expect(enter('run ```ls``` now|')).toBeNull()
    expect(enter('- item|')).toBeNull()
    expect(enter('- ```js|')).toBe('- ```js\n  |')
    expect(enter('- ```js\n  x|')).toBe('- ```js\n  x\n  |')
    // An unindented fence ends the list item, and its block, then opens a new block.
    expect(enter('- ```js\n  x\n```\nmore code|')).toBe('- ```js\n  x\n```\nmore code\n|')
    expect(enter('- ```js\n  x\nsend me|')).toBeNull()
    // A rule is not a list item, and a list numbered from 2 can't break into a paragraph.
    expect(enter('* * *\n  ```js\ncode|')).toBe('* * *\n  ```js\ncode\n|')
    expect(enter('intro\n2. text\n   ```js\ncode|')).toBe('intro\n2. text\n   ```js\ncode\n|')
    expect(enter('intro\n\n2. text\n   ```js\nsend me|')).toBeNull()
    expect(enter('1. a\n   more\n2. ```js\n   x\nsend me|')).toBeNull()
    // A lone tag opens HTML in the item, which ends at `outside`, so the fence below is unlisted.
    expect(enter('- <custom>\noutside\n\n  ```js\ncode|')).toBe(
      '- <custom>\noutside\n\n  ```js\ncode\n|'
    )
    // Four columns in, a fence line is code, so the block is still open.
    expect(enter('```\nx\n    ```|')).toBe('```\nx\n    ```\n    |')
    expect(enter('  ```text\n  example\n    ```\n  still inside|')).toBe(
      '  ```text\n  example\n    ```\n  still inside\n  |'
    )
    expect(enter('    ```\n    foo\n    ```\n\nSend me|')).toBeNull()
  })

  it('leaves an unclosed block on two blank lines, closing its fence', () => {
    expect(enter('```py\nx = 1\n\n|')).toBe('```py\nx = 1\n```\n|')
    expect(enter('  ````\nx\n\n  |')).toBe('  ````\nx\n  ````\n|')
    expect(enter('```\nx\n\n|\n```')).toBe('```\nx\n\n\n|\n```')
  })

  it('continues lists, renumbering through loose lists and nested code, and ends them', () => {
    expect(lineBreak('- [x] done|')).toBe('- [x] done\n- [ ] |')
    expect(lineBreak('09) a|')).toBe('09) a\n10) |')
    expect(lineBreak('1. a|\n2. b\n\n3. c')).toBe('1. a\n2. |\n3. b\n\n4. c')
    expect(lineBreak('8. h|\n9. i\n   - sub')).toBe('8. h\n9. |\n10. i\n    - sub')
    expect(lineBreak('8. h|\n9. ```\n   x\n   ```\n10. tail')).toBe(
      '8. h\n9. |\n10. ```\n    x\n    ```\n11. tail'
    )
    expect(lineBreak('8. h|\n9. ```\n   x\n10. tail')).toBe('8. h\n9. |\n10. ```\n    x\n11. tail')
    expect(lineBreak('8. h|\n9. ```\n   x\n\noutside')).toBe(
      '8. h\n9. |\n10. ```\n    x\n\noutside'
    )
    expect(lineBreak('1. a|\n2. b\n   ```\n   3. code\n   ```\n3. c')).toBe(
      '1. a\n2. |\n3. b\n   ```\n   3. code\n   ```\n4. c'
    )
    expect(lineBreak('1. a|\n  ~~~\n2. text\n  ~~~')).toBe('1. a\n2. |\n  ~~~\n2. text\n  ~~~')
    expect(lineBreak('- one\n- |')).toBe('- one\n|')
    expect(lineBreak('1. a\n   - b\n   - |\n2. c')).toBe('1. a\n   - b\n2. |\n3. c')
    expect(lineBreak('1. p\n   - a\n\n   - |')).toBe('1. p\n   - a\n\n2. |')
    expect(lineBreak('-|')).toBeNull()
    expect(lineBreak('|- one')).toBeNull()
    // Past the item's indent, a code line's tab is code and stays a tab.
    expect(lineBreak('8. h|\n9. ```make\n   a:\n   \tcc\n   ```')).toBe(
      '8. h\n9. |\n10. ```make\n    a:\n    \tcc\n    ```'
    )
  })

  it('ends an empty quote that a rule parts from the quote above', () => {
    expect(lineBreak('> ```\n> x\n---\n> |')).toBe('> ```\n> x\n---\n|')
    // No lazy line goes on with a table, so the quote below is a quote of its own.
    const table = '> | h |\n> | --- |\nplain\n> text'
    const edit = markdownKeyEdit(table, table.length, table.length, 'Enter', true, parsedStructure)
    expect(edit && applyMarkdownTextEdit(table, edit)).toBe(`${table}\n> `)
  })

  it('reads a no-break space after a quote marker as text', () => {
    expect(lineBreak('> text\n> |')).toBe('> text\n> \n> |')
    expect(lineBreak('-  |')).toBe('-  \n- |')
  })

  it('goes on only with a list the parser reads, to the last number a marker may have', () => {
    expect(lineBreak('foo \n2. b|')).toBeNull()
    expect(lineBreak('foo `a\n2. b|` c')).toBeNull()
    expect(lineBreak('999999999. a|')).toBeNull()
  })

  it('leaves a marker in HTML or indented code alone on Tab', () => {
    expect(tab('<div>\n- a\n- b|')).toBeNull()
    expect(tab('<!--\n- a\n- b|\n-->')).toBeNull()
    expect(tab('    - a\n    - b|')).toBeNull()
    expect(lineBreak('    - a|')).toBeNull()
  })

  it('nests an item only where it stays one', () => {
    expect(tab('- a\n- <div>x</div>|')).toBe('- a\n  - <div>x</div>|')
    // An empty item nests as one that holds text will once it is typed.
    expect(tab('- a\n- |')).toBe('- a\n  - |')
    expect(tab('1. a\n2. |')).toBe('1. a\n   1. |')
    expect(tab('1. a\n2. |\n3. c')).toBe('1. a\n   1. |\n2. c')
    expect(shiftTab('1. a\n   1. |\n2. c')).toBe('1. a\n2. |\n3. c')
    expect(tab('1. a\n2.|')).toBe('1. a\n   1.|')
    // An empty item ends at a blank line: the text past it stays where it is.
    expect(tab('- a\n- |\n\n  text')).toBe('- a\n  - |\n\n  text')
    // The fence above is open to the end of its item; nested, the item would be its code.
    expect(tab('- a\n  ```\n  code\n- b|')).toBeNull()
  })

  it('moves only the lines that reach an item’s text with it', () => {
    const fence = '1. a\n2. b|\n  ```\n  npm i\n  ```'
    expect(tab(fence)).toBe('1. a\n   1. b|\n  ```\n  npm i\n  ```')
  })

  it('adds an item or quote line only where it stays one and keeps lazy lines in', () => {
    expect(lineBreak('text\n- |a')).toBeNull()
    expect(lineBreak('text\n1. |a')).toBeNull()
    expect(lineBreak('\tcode\n- |b')).toBeNull()
    expect(lineBreak('- a|\nlazy')).toBeNull()
    expect(lineBreak('   - d|\n    ind')).toBeNull()
    expect(lineBreak('> q|\n    ind')).toBeNull()
    // Split, the lazy line goes on with the new item's text.
    expect(lineBreak('- a|b\nlazy')).toBe('- a\n- |b\nlazy')
    // A line four columns past the text goes on with its paragraph; alone, it would be code.
    expect(lineBreak('> q|\n    - n')).toBeNull()
    expect(lineBreak('- a|\n      - n')).toBeNull()
    expect(lineBreak('- |\n\ta')).toBeNull()
    // An empty quote line ends the quote only where nothing follows it.
    expect(lineBreak('10. z\n>|\n    ind')).toBeNull()
    // A quote in an item holds a lazy line below the item too.
    expect(lineBreak('- > m|\nx')).toBeNull()
    expect(lineBreak('1. > m|\nx')).toBeNull()
    expect(lineBreak('- a\n  > m|\nx')).toBeNull()
    expect(lineBreak('- > m|\n- n')).toBe('- > m\n  > |\n- n')
    expect(lineBreak('- a\n  - > m|\n    > n')).toBe('- a\n  - > m\n    > |\n    > n')
    // A new line under a setext heading's text would leave its underline a paragraph or a rule.
    expect(lineBreak('> m|\n> ===')).toBeNull()
    expect(lineBreak('> m|\n> ---')).toBeNull()
    expect(lineBreak('- m|\n  ===')).toBeNull()
    expect(lineBreak('> # m|')).toBe('> # m\n> |')
  })

  it('moves no item where a lazy line below would turn into an underline', () => {
    expect(shiftTab('>\n  - c|\n  ===')).toBeNull()
    // One item taken in as text and one made from text would keep the count, not the items.
    expect(shiftTab('  - b|\n  2. y\n    - c')).toBeNull()
  })

  it('makes no item of a line that goes on with the text under the new one', () => {
    expect(lineBreak('- Released in|\n  2024. Next')).toBeNull()
    expect(lineBreak('1. Released in|\n   2024. Next')).toBeNull()
    expect(lineBreak('- a|\n  - b')).toBe('- a\n- |\n  - b')
  })

  it('stops renumbering before a tenth digit', () => {
    expect(lineBreak('999999998. a|\n999999999. b')).toBe(
      '999999998. a\n999999999. |\n999999999. b'
    )
  })

  it('keeps an opening fence’s own indent when Enter goes before its marker', () => {
    expect(enter('|   ```\ncode\n```')).toBe('\n|   ```\ncode\n```')
    expect(enter(' |  ```\ncode\n   ```')).toBe(' \n |  ```\ncode\n   ```')
    // A box alone at the line's end is the item's text, which a line break keeps.
    expect(lineBreak('- [ ]|')).toBe('- [ ]\n- |')
    expect(lineBreak('- [ ] |')).toBe('|')
    expect(lineBreak(' | ```\n  x\n  ```')).toBe(' \n | ```\n  x\n  ```')
    expect(lineBreak('- a\n | ```\n  x\n  ```')).toBe('- a\n \n | ```\n  x\n  ```')
    // In the list marker before the fence, the key does what it does by default.
    expect(enter('-| ```\ncode\n```')).toBeNull()
    expect(enter('1|. ```\n   code\n   ```')).toBeNull()
    // Right before the fence, the empty marker left behind would underline the paragraph above.
    expect(enter('hello\n- |```\n  code\n  ```')).toBeNull()
    expect(lineBreak('hello\n- |```\n  code\n  ```')).toBeNull()
    // Inside the marker, a break would split the fence.
    expect(enter('`|``\nx\n```')).toBeNull()
    expect(enter('~~|~\nx\n~~~')).toBeNull()
  })

  it('makes or grows no table where its lines go on with a quote or item, or under a delimiter row', () => {
    // The table's pipes would read as the caret, so the caret goes at the text's end here.
    const atEnd = (text: string) => {
      const edit = markdownKeyEdit(text, text.length, text.length, 'Enter', true, parsedStructure)
      return edit && applyMarkdownTextEdit(text, edit)
    }
    expect(atEnd('> q\n| a | b |')).toBeNull()
    expect(atEnd('- item\n| a | b |')).toBeNull()
    expect(atEnd('> q\n| a | b |\n| --- | --- |\n| 1 | 2 |')).toBeNull()
    expect(atEnd('para\n| a | b |')).toBe('para\n| a | b |\n| --- | --- |\n|  |  |')
    // An indented line goes on with the item's or quote's text too, and so do the rows after it.
    expect(atEnd('- x\n    more\n| a |')).toBeNull()
    expect(atEnd('> x\n\tmore\n| a |\n| --- |\n| 1 |')).toBeNull()
    // Lazy rows inside a quote's text are no table: the quote goes on instead.
    expect(atEnd('> q\na | b\n-- | --\n> q')).toBe('> q\na | b\n-- | --\n> q\n> ')
    const mismatched = '| a | b | c |\n|---|---|'
    const edit = markdownKeyEdit(mismatched, 13, 13, 'Enter', true, parsedStructure)
    expect(edit).toBeNull()
  })

  it('adds no empty item above its own text past a blank line, or above a lone tag', () => {
    expect(lineBreak('- a|\n\n  b')).toBeNull()
    expect(lineBreak('- a|\n\n      c')).toBeNull()
    expect(lineBreak('1. a|\n\n   b')).toBeNull()
    expect(lineBreak('> a|\n<b>\n```')).toBeNull()
    expect(lineBreak('- a|\n<b>\n```\nx')).toBeNull()
    // Split, the text after the caret goes to the new item, which keeps what follows.
    expect(lineBreak('- a|b\n\n  c')).toBe('- a\n- |b\n\n  c')
  })

  it('keeps items nested when the tab after a moved marker widens', () => {
    expect(tab('1. a\n2.\tb|\n\t- c')).toBe('1. a\n   1.\tb|\n        - c')
  })

  it('outdents no code line into the block’s closing fence', () => {
    expect(shiftTab('```\n    ```|\nx\n```')).toBeNull()
  })

  it('reads an item after a quote line as an item, whatever its number', () => {
    expect(shiftTab('> q\n2) ```js\n   a|')).toBeNull()
  })

  it('moves no item where code below would go into or out of an item', () => {
    expect(tab('- a\n1. p|\n  ```\n> x')).toBeNull()
    expect(shiftTab('- a\n  1. p|\n  ```\n> x')).toBeNull()
  })

  it('reads a fence line four columns in as code and a no-break space line as text', () => {
    expect(enter('  ```\nx\n    ```\nfoo|')).toBe('  ```\nx\n    ```\nfoo\n|')
    expect(enter('```\nx\n \n|')).toBe('```\nx\n \n\n|')
    // Not blank, the line ends the item and the code in it.
    expect(enter('- a\n  ```\n  x\n \n  y|')).toBeNull()
  })

  it('reads a fence four columns in as indented code, not a code block', () => {
    expect(enter('    ```js\nx|')).toBeNull()
    expect(enter('Run:\n    ```\nx|')).toBeNull()
    expect(enter('\t```\nx|')).toBeNull()
  })

  it('keeps a quoted code line tab on the next line', () => {
    expect(lineBreak('> ```make\n> \tcc|')).toBe('> ```make\n> \tcc\n> \t|')
  })

  it('opens no code from a fence inside quoted HTML', () => {
    expect(enter('> <!--\n> ```\n> -->\n> x|')).toBeNull()
    expect(lineBreak('> <!--\n> ```\n> -->\n> x|')).toBe('> <!--\n> ```\n> -->\n> x\n> |')
  })

  it('nests and unnests list items with Tab and Shift+Tab', () => {
    expect(tab('- a\n- b|\n  - c\n- d')).toBe('- a\n  - b|\n    - c\n- d')
    expect(tab('- a\n- b|\n  body\n\n  more\n- c')).toBe('- a\n  - b|\n    body\n\n    more\n- c')
    expect(tab('1. a\n2. b|\n3. c')).toBe('1. a\n   1. b|\n2. c')
    expect(tab('- a\n  - b\n- c|')).toBe('- a\n  - b\n  - c|')
    expect(shiftTab('- a\n  - b|\n    - c')).toBe('- a\n- b|\n  - c')
    expect(shiftTab('- a\n  - b|\n\t- c')).toBe('- a\n- b|\n  - c')
    expect(tab('- a\n- b|\n\t- c')).toBe('- a\n  - b|\n      - c')
    expect(shiftTab('1. p\n   1. a|\n   2. b')).toBe('1. p\n2. a|\n   1. b')
    expect(shiftTab('1. a\n   1. b|\n2. c')).toBe('1. a\n2. b|\n3. c')
    expect(shiftTab('9. parent\n   1. promote|\n   2. sibling\n      - child\n10. end')).toBe(
      '9. parent\n10. promote|\n    1. sibling\n       - child\n11. end'
    )
    expect(tab('- first|')).toBeNull()
    expect(tab('1. a\n   ```\n   8. example\n   ```\n2. b|')).toBe(
      '1. a\n   ```\n   8. example\n   ```\n   1. b|'
    )
    expect(shiftTab('9. p\n   1. c|\n      ```\n      x\n      ```')).toBe(
      '9. p\n10. c|\n    ```\n    x\n    ```'
    )
    expect(shiftTab('- a|')).toBeNull()
    // The parser reads this line as a rule, which is no item to move.
    expect(shiftTab('- a\n\t- - -|\n\t  child')).toBeNull()
  })

  it('keeps the siblings left behind nested when the promoted item keeps its own marker', () => {
    expect(shiftTab('- p\n  1. a|\n  2. b')).toBe('- p\n1. a|\n   1. b')
    expect(shiftTab('1. p\n   1)  a|\n   2)  b')).toBe('1. p\n1)  a|\n    1)  b')
    expect(shiftTab('  1. a|\n  2. b')).toBe('1. a|\n   1. b')
  })

  it('keeps children nested when a tab after the marker advances to the next stop', () => {
    expect(
      shiftTab('99. parent\n\n    9. promote|\n    10.\tsibling\n        - child\n100. end')
    ).toBe('99. parent\n\n100. promote|\n     1.\tsibling\n        - child\n101. end')
    expect(shiftTab('99. parent\n\n    9.\tpromote|\n        - child\n    10. sib\n100. end')).toBe(
      '99. parent\n\n100.\tpromote|\n        - child\n        1. sib\n101. end'
    )
    // Only a list from 1 can interrupt a paragraph, so this is no item.
    expect(shiftTab('99. parent\n    9. promote|\n100. end')).toBeNull()
    expect(tab('9. a\n10.\tb|\n    c')).toBe('9. a\n   1.\tb|\n        c')
  })

  it('pads a renumbered item only when its number was written with a leading zero', () => {
    expect(tab('8. a\n9. b|\n10. c\n11. d')).toBe('8. a\n   1. b|\n9. c\n10. d')
    expect(tab('08. a\n09. b|\n10. c\n11. d')).toBe('08. a\n    1. b|\n9. c\n10. d')
    expect(tab('07. a\n08. b|\n09. c')).toBe('07. a\n    1. b|\n08. c')
    expect(lineBreak('1. a|\n09. b')).toBe('1. a\n2. |\n03. b')
  })

  it('continues a quote, and ends it from an empty quoted line', () => {
    expect(lineBreak('> a|')).toBe('> a\n> |')
    expect(lineBreak('>> a|b')).toBe('>> a\n>> |b')
    expect(lineBreak('>  > a|')).toBe('>  > a\n>  > |')
    expect(lineBreak('> a\n> |')).toBe('> a\n|')
    expect(lineBreak('>|')).toBe('|')
    expect(lineBreak('|> a')).toBeNull()
    // A tab makes indented code, so this is not an empty quote to remove.
    expect(lineBreak('\t>|')).toBeNull()
    expect(enter('> a|')).toBeNull()
  })

  it('keeps the characters of quoted code, which may look like quote markers', () => {
    expect(lineBreak('> ```\n> >|\n> ```')).toBe('> ```\n> >\n> |\n> ```')
    expect(lineBreak('> > ~~~\n> > x|')).toBe('> > ~~~\n> > x\n> > |')
    expect(lineBreak('>\t\t>|')).toBe('>\t\t>\n> |')
    // The tab's two spare columns and two spaces make four: the `>` is code, not a marker.
    expect(lineBreak('>\t  >|')).toBe('>\t  >\n> |')
  })

  it('steps below a trailing closing fence on ArrowDown or ArrowRight at its end', () => {
    expect(arrowDown('```ts\nhello\n```|')).toBe('```ts\nhello\n```\n|')
    expect(arrowDown('```ts\nhello\n|```')).toBe('```ts\nhello\n```\n|')
    expect(arrowRight('```ts\nhello\n```|')).toBe('```ts\nhello\n```\n|')
    expect(arrowRight('```ts\nhello\n|```')).toBeNull()
    expect(arrowDown('~~~\nhi\n~~~  |')).toBe('~~~\nhi\n~~~  \n|')
    expect(arrowDown('- ```\n  x\n  ```|')).toBe('- ```\n  x\n  ```\n|')
    expect(arrowDown('```\n```|')).toBe('```\n```\n|')
    expect(shiftArrowDown('```ts\nhello\n```|')).toBeNull()
    expect(arrowDown('```ts\nhello\n```\nafter|')).toBeNull()
    expect(arrowDown('```ts\nhello\n```|\nafter')).toBeNull()
    expect(arrowDown('```ts\nhello|')).toBeNull()
    expect(arrowDown('```|')).toBeNull()
    // Inside HTML a fence is HTML text, so there is no code frame to step out of.
    expect(arrowDown('<!--\n```\nx\n```|')).toBeNull()
  })

  it('indents the code lines a selection covers', () => {
    expect(tab('```\na|\n```')).toBe('```\na  |\n```')
    expect(tab('```\n«a\nb»\n```')).toBe('```\n  «a\n  b»\n```')
    expect(shiftTab('```\n  «a\n\tb»\n```')).toBe('```\n«a\nb»\n```')
    expect(tab('```\n«a\nb\n»```')).toBe('```\n  «a\n  b\n»```')
    expect(shiftTab('```\nflat|\n```')).toBeNull()
    // A list item's code keeps the item's indent, or it would leave the block.
    expect(shiftTab('- ```js\n  code|')).toBeNull()
    expect(shiftTab('- ```js\n    code|')).toBe('- ```js\n  code|')
    expect(tab('«```\na»')).toBeNull()
  })
})
