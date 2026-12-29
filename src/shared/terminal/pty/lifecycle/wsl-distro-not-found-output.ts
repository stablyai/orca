// wsl.exe localizes its sentence but not the error code that newer builds print after it.
const DISTRO_NOT_FOUND = /WSL_E_DISTRO_NOT_FOUND|There is no distribution with the supplied name/i

// wsl.exe prints the refusal before anything else, so a short head is enough and bounds the cost.
const OUTPUT_HEAD_LIMIT = 4096

/** wsl.exe's refusal for a distro that is not registered (unregistered, or never installed). */
export function isWslDistroNotFoundText(text: string): boolean {
  return DISTRO_NOT_FOUND.test(text)
}

export type WslDistroNotFoundDetector = {
  observe: (data: string) => void
  detected: () => boolean
}

/** Keeps a process's first output and tests it only when asked, at exit, never per chunk. */
export function createWslDistroNotFoundDetector(
  limit = OUTPUT_HEAD_LIMIT
): WslDistroNotFoundDetector {
  let head = ''
  return {
    observe(data) {
      if (head.length < limit) {
        head += data.slice(0, limit - head.length)
      }
    },
    detected: () => isWslDistroNotFoundText(head)
  }
}
