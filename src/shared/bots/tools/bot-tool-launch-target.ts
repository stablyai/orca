const LAUNCHER = /^(?:docker|uv|bun|deno) run$|^pnpm dlx$|^npm exec$|^cmd \/c$/i

/** The program of a `docker run`, `uv run`, `pnpm dlx`… command, whose next word names no tool. */
export function botToolLauncher(words: readonly string[]): string | undefined {
  const program = (words[0] ?? '')
    .split(/[\\/]/)
    .at(-1)!
    .replace(/\.(?:exe|cmd)$/i, '')
  return LAUNCHER.test(`${program} ${words[1]}`) ? program.toLowerCase() : undefined
}

const DOCKER_SWITCH = /^-[dit]+$|^--(?:detach|init|interactive|privileged|read-only|rm|tty)$/
/** An image, captured without its registry, tag and digest. */
const IMAGE =
  /^(?:(?:localhost|[\w-]+(?:\.[\w-]+)+)(?::\d+)?\/)?([a-z\d][a-z\d._-]*(?:\/[a-z\d][a-z\d._-]*)*)(?::[\w.-]+)?(?:@sha256:[a-f\d]+)?$/

function dockerImage(args: readonly string[]): string | undefined {
  // Why: a word after another flag may be its value, and a bare one later the rest of an unquoted value.
  const image = args.find((arg, index) => {
    const previous = args[index - 1]
    return (
      !arg.startsWith('-') &&
      (!previous || DOCKER_SWITCH.test(previous) || (arg.includes('/') && /^[^-]|=/.test(previous)))
    )
  })
  return IMAGE.exec(image ?? '')?.[1]
}

function runnerTarget(args: readonly string[]): string | undefined {
  // Why: any other flag may take a value, which must not pass for the package.
  const target = args.find((arg) => !/^(?:-[yAq]|--(?:yes|quiet)?)$/.test(arg))
  if (!target || /^-|[\s=]|:\/\//.test(target)) {
    return undefined
  }
  const name = target.replace(/^(?:npm|jsr):/, '')
  return /^[^\\/]+\.(?:py|[cm]?[jt]s)$/.test(name) ? `./${name}` : name
}

/** The image, package or script a launcher's command starts; undefined when unsure. */
export function botToolLaunchTarget(words: readonly string[]): string | undefined {
  const args = words.slice(2)
  return botToolLauncher(words) === 'docker' ? dockerImage(args) : runnerTarget(args)
}
