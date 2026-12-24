import { spawn } from 'node:child_process'

/** Opens a file or URL with the platform's default handler, without blocking. */
export function openPath(path: string): void {
  const [command, args] =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', path]]
      : process.platform === 'darwin'
        ? ['open', [path]]
        : ['xdg-open', [path]]
  const child = spawn(command, args, { detached: true, stdio: 'ignore' })
  child.unref()
}
