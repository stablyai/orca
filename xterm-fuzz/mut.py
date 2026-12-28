import shutil,sys,os,re
src=sys.argv[1]; out='mut'
M={
 'sign-loadcell':('common/buffer/BufferLine.ts','cell.fg = this._compactFg >>> 0;','cell.fg = this._compactFg;'),
 'sign-copycells':('common/buffer/BufferLine.ts','const uniformFg = src._compactFg >>> 0;','const uniformFg = (src._compactFg & 0x7fffffff);'),
 'style-cache-no-idx':('common/fast/LineCells.ts','while (j < cols && cIdx[j] === $indices[j]) {','while (j < cols) {'),
 'clone-shares-combined':('common/buffer/BufferLine.ts','newLine._copySparseMapsFrom(this);','newLine._copySparseMapsFrom(this); if (this._flags & 8) $combinedMap.set(newLine, $combinedMap.get(this)!);'),
 'stale-cache':('common/buffer/BufferLine.ts','''  public setCell(index: number, cell: ICellData): void {
    this._ensureUnpacked();
    this._flags = (this._flags & ~LineFlag.CACHE_VALID) | 0;''','''  public setCell(index: number, cell: ICellData): void {
    this._ensureUnpacked();'''),
 'bloom-esc':('common/parser/EscapeSequenceParser.ts','this._escCustomMask |= 1 << ((ident ^ (ident >>> 8)) & 31);','this._escCustomMask |= 1 << (ident & 31);'),
 'osc-builtin-after-handled':('common/parser/OscParser.ts','const runBuiltin = !this._handled && success','const runBuiltin = success'),
 'osc-chunk-join':('common/parser/OscParser.ts','if (builder.append(this._builtinChunk)) {','if (builder.append("")) {'),
 'resume-skips-builtin':('common/parser/EscapeSequenceParser.ts','if (handlerPos < 0 && this._builtinCsi !== undefined) {','if (false) {'),
 'csi-ident-swap':('common/InputHandler.ts','case 0x5e: return this.scrollDown(params);','case 0x5e: return this.scrollUp(params);'),
 'wrap-lost-on-copy':('common/buffer/BufferLine.ts','newLine._flags = (this._flags & LineFlag.IS_WRAPPED) | 0;','newLine._flags = 0;'),
 'tabclear-noop':('common/InputHandler.ts','this._activeBuffer.tabs[this._activeBuffer.x] = undefined;',';'),
}
for n,(f,a,b) in M.items():
  d=f'{out}/{n}'; shutil.copytree(src,d); p=f'{d}/src/{f}'; s=open(p).read(); assert a in s,n; open(p,'w').write(s.replace(a,b))
  e=open('bun-pr.ts').read(); e=re.sub(r"from '[^']*source/index.ts'","from './source/index.ts'",e).replace("'./source/index.ts'",f"'./{n}/index.ts'").replace("'./core.ts'","'../core.ts'"); open(f'{out}/{n}.ts','w').write(e)
