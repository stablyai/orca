// Structural sharing for JSON-shaped answers: what an answer repeats keeps the identity it had, so a
// reader comparing by identity re-renders only for what changed.

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** `next`, with every part equal to `previous`'s part at the same place replaced by that part; `previous`
 *  itself when the two are equal. Arrays match by index, objects by key. */
export function reuseEqualJson<T>(previous: unknown, next: T): T {
  if (Object.is(previous, next)) {
    return next
  }
  if (Array.isArray(previous) && Array.isArray(next)) {
    let merged: unknown[] | undefined = previous.length===next.length ? undefined : []
    for(let index=0;index<next.length;index++){
      const item:unknown=next[index]
      const kept=index<previous.length ? reuseEqualJson(previous[index],item) : item
      if(!merged && kept!==previous[index]) merged=previous.slice(0,index)
      if(merged) merged.push(kept)
    }
    const same=!merged
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `previous` equals `next` part for part, so it is a T.
    return (same ? previous : merged) as T
  }
  if (isPlainObject(previous) && isPlainObject(next)) {
    const keys = Object.keys(next)
    let same = true
    let merged: Record<string,unknown> | undefined
    for (let i=0;i<keys.length;i++) {
      const key=keys[i]!
      const owned=Object.hasOwn(previous,key)
      const kept=owned ? reuseEqualJson(previous[key],next[key]) : next[key]
      same &&= owned && kept===previous[key]
      if(!same){
        if(!merged) {
          merged={}
          // Replay the verified prefix in next's enumeration order.
          for(let j=0;j<i;j++){
            const prior=keys[j]!
            merged[prior]=previous[prior]
          }
        }
        merged[key]=kept
      }
    }
    if(same && keys.length!==Object.keys(previous).length){
      same=false
      merged={}
      for(const key of keys) merged[key]=previous[key]
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `merged` holds `next`'s keys with equal values, so it is a T; so is an equal `previous`.
    return (same ? previous : merged) as T
  }
  return next
}
