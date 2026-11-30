// Echoes every input byte back at once, like a tty's echo; the Windows focused pane runs this (there is no `cat` echo there).
process.stdin.setRawMode?.(true)
process.stdin.on('data', (chunk) => process.stdout.write(chunk))
