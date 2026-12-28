// Prints a fixed scene for each key it receives; keeps running so no prompt ever appears.
const E = '\x1b', C = E + '['
let s = 12345
const rnd = (n) => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0), (s >>> 8) % n)
const reset = `${C}?1049l${C}0m${C}r${C}3J${C}2J${C}H${C}?25l`
const end = (n) => `${C}0m\r\nSCENE-${n}-DONE`
const colours = () => {
  let o = ''
  for (let i = 0; i < 16; i++) o += `${C}${i < 8 ? 30 + i : 82 + i}m${C}${i < 8 ? 47 - i : 115 - i}m c${i.toString(16)} `
  o += `${C}0m\r\n`
  for (let r = 0; r < 8; r++) { for (let i = 0; i < 32; i++) o += `${C}48;5;${r * 32 + i}m${C}38;5;${255 - r * 32 - i}m${i % 10} `; o += `${C}0m\r\n` }
  for (let i = 0; i < 64; i++) o += `${C}38;2;${i * 4};${255 - i * 4};${(i * 37) & 255}m${C}48;2;${255 - i * 4};${(i * 11) & 255};${i * 4}m#`
  o += `${C}0m\r\n`
  for (const a of [1, 2, 3, 4, 7, 8, 9, 53, '1;3', '2;4', '1;7;31', '3;9;34', '4;7;42']) o += `${C}${a}mattr${a}${C}0m `
  o += '\r\n'
  for (let u = 0; u < 6; u++) o += `${C}4:${u};58:2::${u * 40}:200:${250 - u * 40}mline${u}${C}58:5:${u + 9}mind${u}${C}59mdef${u}${C}0m `
  o += `\r\n${C}44mblue fill${C}K${C}0m\r\n${C}48;2;90;20;60mtrue fill${C}K${C}0m\r\n${C}7minverse fill${C}K${C}0m\r\n`
  o += `${C}41mabcdefghij${C}5D${C}42m${C}3X${C}43m${C}2@${C}45m${C}1P${C}0m\r\n`
  return o + `${C}1;31mbold red${C}22;39m plain ${C}38;5;1m idx1 ${C}1mbold idx1${C}0m`
}
const wide = () => {
  const w = ['漢字かな交じり文', '한국어 텍스트', '😀😃🚀🔥', '👩‍👩‍👧‍👦 👨🏽‍💻 🏳️‍🌈', '🇯🇵🇺🇸🇫🇷', 'e\u0301a\u0308o\u0302n\u0303 Z\u0351\u036b\u0343\u036a', '\u1112\u1161\u11ab', 'नमस्ते दुनिया', 'שלום עולם', 'ภาษาไทย', '❤️ ☎️ ✔︎', '─│┌┐└┘├┤┬┴┼═║╔╗', '█▓▒░▀▄▌▐▖▗▘▝', '\ue0b0\ue0b2\ue0b1', '->=>!=<===']
  let o = ''
  w.forEach((t, i) => { o += `${C}${31 + (i % 6)}m${t}${C}0m | ${C}4;1m${t}${C}0m | ${C}7m${t}${C}0m\r\n` })
  o += `${'漢'.repeat(70)}\r\n${'e\u0301'.repeat(170)}\r\nx${'😀'.repeat(75)}\r\n`
  o += `漢字漢字漢字\r${C}3CX${C}2C${C}P\r\ne\u0301e\u0301e\u0301e\u0301\r${C}2@XY${C}3C${C}2P\r\n漢e\u0301漢e\u0301\r${C}2CQ`
  return o
}
const links = () => {
  const l = (id, u, t) => `${E}]8;${id ? 'id=' + id : ''};${u}${E}\\${t}${E}]8;;${E}\\`
  let o = `${l('', 'https://example.com/a', 'plain link')} and ${l('x', 'https://example.com/b', `${C}32mgreen link${C}0m`)} and ${l('x', 'https://example.com/b', 'same id')}\r\n`
  o += `see https://example.com/some/path?q=1 here\r\n${l('w', 'https://example.com/wrap', 'wrapped link '.repeat(16))}\r\n${l('', 'https://example.com/c', '漢字 e\u0301 linked')}\r\n`
  for (let i = 0; i < 12; i++) o += `${l('', `https://example.com/${i}`, `row ${i}`)} ${C}4mnot a link${C}0m ${l('r' + (i % 3), `https://example.com/r${i % 3}`, `${C}4:3;58:5:${i + 1}mstyled ${i}${C}0m`)}\r\n`
  return o
}
const scroll = () => {
  s = 777
  const p = ['alpha', 'needle', '漢字', 'e\u0301clair', '😀', 'tail  ', '    ', 'path/to/file.ts:12', '한국', 'zero']
  let o = ''
  for (let i = 0; i < 1500; i++) {
    o += `${i} `
    for (let k = rnd(40); k > 0; k--) {
      const r = rnd(9)
      if (r === 0) o += `${C}38;5;${rnd(256)}m`; else if (r === 1) o += `${C}48;2;${rnd(256)};${rnd(256)};${rnd(256)}m`
      else if (r === 2) o += `${C}4:${1 + rnd(5)};58:5:${rnd(256)}m`; else if (r === 3) o += `${C}0m`; else if (r === 4) o += `${C}${[1, 3, 7, 9][rnd(4)]}m`
      o += p[rnd(p.length)] + ' '
    }
    o += `${C}0m\r\n`
  }
  return o
}
const tui = () => {
  s = 4242
  let o = `${C}?1049h${C}2J${C}H`
  for (let y = 1; y <= 24; y++) o += `${C}${y};1H${C}48;5;${16 + y * 3}m row ${y} ${'·'.repeat(60)}${C}0m`
  o += `${C}4;18r`
  for (let i = 0; i < 400; i++) {
    const y = 4 + rnd(14)
    o += [`${C}${y};1H${C}1L`, `${C}${y};1H${C}1M`, `${C}${y};${1 + rnd(60)}H${C}${1 + rnd(5)}@`, `${C}${y};${1 + rnd(60)}H${C}${1 + rnd(5)}P`, `${C}18;1H\n`, `${C}4;1H${E}M`, `${C}${y};${1 + rnd(50)}H${C}38;5;${rnd(256)};48;5;${rnd(256)}m漢字e\u0301${i}`, `${C}${y};${1 + rnd(50)}H${C}${1 + rnd(9)}X`][[0, 1, 2, 3, 4, 5, 6, 6, 6, 6, 6, 6, 7][rnd(13)]]
  }
  return o + `${C}r${C}0m${C}23;1H`
}
const scenes = { 1: colours, 2: wide, 3: links, 4: scroll, 5: tui }
process.stdin.setRawMode?.(true)
process.stdin.on('data', (d) => { for (const k of d.toString()) if (scenes[k]) process.stdout.write(reset + scenes[k]() + end(k)) })
process.stdout.write(`${reset}SCENE-0-DONE`)
setInterval(() => {}, 1 << 30)
