export const readFileSync = () => { throw new Error('no fs') }
export const tmpdir = () => '/tmp'
export const join = (...p: string[]) => p.join('/')
export const randomUUID = () => globalThis.crypto.randomUUID()
