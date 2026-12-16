// Remove only the spaces shared by every nonblank selection row so copied agent gutters disappear without losing relative code/list indentation.
// Column-0 or mid-line selections share no gutter and stay untouched.

// Selections contain expanded tabs and xterm-normalized NBSP, so only plain spaces need matching.
const LEADING_SPACES = /^ */

type SelectionLine = { indent: number; text: string; terminator: string }

// Keep Windows CR with its row; otherwise a blank CRLF row appears to have zero-indent content and cancels the gutter.
function parseLine(rawLine: string): SelectionLine {
  const carriageReturn = rawLine.endsWith('\r')
  const text = carriageReturn ? rawLine.slice(0, -1) : rawLine
  return {
    indent: LEADING_SPACES.exec(text)?.[0].length ?? 0,
    text,
    terminator: carriageReturn ? '\r' : ''
  }
}

function measureGutter(selection:string):number {
  let gutter=Infinity
  let start=0
  while(start<selection.length){
    const newline=selection.indexOf('\n',start)
    const end=newline<0 ? selection.length : newline
    const stop=end>start && selection.charCodeAt(end-1)===13 ? end-1 : end
    let pos=start
    const limit=Math.min(stop,start+gutter)
    while(pos<limit && selection.charCodeAt(pos)===32) pos++
    if(pos<stop){
      gutter=Math.min(gutter,pos-start)
      if(!gutter) return 0
    }
    start=end+1
  }
  return Number.isFinite(gutter)?gutter:0
}

export function stripTerminalSelectionGutter(selection: string): string {
  if(!selection || !/^[ \r\n]/.test(selection)) return selection
  if(!selection.includes('\n')){
    const {indent,text}=parseLine(selection)
    return indent===text.length ? selection : selection.slice(indent)
  }
  const gutter = measureGutter(selection)
  if (gutter === 0) {
    return selection
  }
  return selection.split('\n').map(parseLine)
    .map(({ indent, text, terminator }) => text.slice(Math.min(indent, gutter)) + terminator)
    .join('\n')
}
