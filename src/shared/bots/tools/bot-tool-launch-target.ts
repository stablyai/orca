const LAUNCHER = /^(?:docker|uv|bun|deno) run$|^pnpm dlx$|^npm exec$|^cmd \/c$/i

/** The program of a `docker run`, `uv run`, `pnpm dlx`… command, whose next word names no tool. */
export function botToolLauncher(words: readonly string[]): string | undefined {
  const program = (words[0] ?? '')
    .split(/[\\/]/)
    .at(-1)!
    .replace(/\.(?:exe|cmd)$/i, '')
  return LAUNCHER.test(`${program} ${words[1]}`) ? program.toLowerCase() : undefined
}

const DOCKER_SWITCH =
  /^(?:-[ditPq]+|--(?:detach|init|interactive|no-healthcheck|privileged|publish-all|quiet|read-only|rm|sig-proxy|tty)?)$/
const DOCKER_VALUE_FLAG =
  /^(?:-[ditPq]*[acehlmpuvw]|--(?:add-host|cap-add|cap-drop|cpus|device|dns|entrypoint|env|env-file|gpus|hostname|ipc|label|log-driver|log-opt|memory|mount|name|net|network|pid|platform|publish|pull|restart|runtime|security-opt|shm-size|tmpfs|ulimit|user|userns|volume|volumes-from|workdir))$/
/** `--env=KEY`, `-eKEY`, `-e=KEY`: a flag with its value in the same word. */
const DOCKER_ATTACHED_VALUE = /^(?:--[a-z\d-]+=|-[ditPq]*[acehlmpuvw]=?.)/
/** An image, captured without its tag and digest. */
const IMAGE =
  /^([a-z\d][a-z\d._-]*(?::\d+(?=\/))?(?:\/[a-z\d][a-z\d._-]*)*)(?::[\w.-]+)?(?:@sha\d+:[a-f\d]+)?$/

function dockerImage(args: readonly string[]): string | undefined {
  let index = 0
  let hasValue = false
  for (; args[index]?.startsWith('-'); index += 1) {
    if (DOCKER_SWITCH.test(args[index])) {
      continue
    }
    hasValue = true
    if (DOCKER_VALUE_FLAG.test(args[index])) {
      index += 1
    } else if (!DOCKER_ATTACHED_VALUE.test(args[index])) {
      // Why: guessing whether an unknown flag takes a value could show that value as the name.
      return undefined
    }
  }
  const image = IMAGE.exec(args[index] ?? '')?.[1]
  const slash = image?.indexOf('/') ?? -1
  // Why: a bare word here may be the rest of an unquoted value, as in `-e KEY=Bearer secret`.
  if (!image || (slash === -1 && hasValue)) {
    return undefined
  }
  const host = image.slice(0, Math.max(slash, 0))
  return /[.:]|^localhost$/.test(host) ? image.slice(slash + 1) : image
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
  const launcher = botToolLauncher(words)
  if (launcher === 'cmd') {
    return /^npx(?:\.cmd)?$/i.test(words[2] ?? '') ? runnerTarget(words.slice(3)) : undefined
  }
  return launcher === 'docker' ? dockerImage(words.slice(2)) : runnerTarget(words.slice(2))
}
