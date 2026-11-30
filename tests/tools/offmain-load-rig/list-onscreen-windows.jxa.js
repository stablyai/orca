ObjC.import('CoreGraphics')
ObjC.import('Foundation')
const list = ObjC.castRefToObject(
  $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0)
)
const out = []
for (let i = 0; i < list.count; i++) {
  const w = list.objectAtIndex(i)
  const owner = ObjC.unwrap(w.objectForKey('kCGWindowOwnerName'))
  const name = ObjC.unwrap(w.objectForKey('kCGWindowName'))
  const pid = ObjC.unwrap(w.objectForKey('kCGWindowOwnerPID'))
  const layer = ObjC.unwrap(w.objectForKey('kCGWindowLayer'))
  out.push(`${pid}\t${layer}\t${owner}\t${name ?? ''}`)
}
out.join('\n')
