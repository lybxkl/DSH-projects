/**
 * Showing a delivered file's folder in this machine's file manager.
 *
 * The page runs in a browser and cannot tell a desktop host from a server, so the probe and the launch both live here:
 * a host without a desktop answers "cannot" and the page keeps its button hidden instead of offering a dead one. Only
 * paths the caller already resolved inside a bound workspace reach this module; it never takes one from the page.
 */
import { spawn } from 'node:child_process'
import { dirname } from 'node:path'

const NO_DESKTOP = '这台机器没有可用的桌面，打不开文件夹；先下载文件'

/** Launch a detached helper that survives this request; the host never waits for the file manager to close. */
function launch(command, args) {
  return new Promise((resolve, reject) => {
    let settled = false
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: false })
    // explorer.exe and open leave with a non-zero code even when they worked; only a failed start counts as an error.
    child.once('error', error => { if (!settled) { settled = true; reject(new Error(`打不开文件夹：${error.message}`)) } })
    child.once('spawn', () => { if (!settled) { settled = true; child.unref(); resolve() } })
  })
}

export class Reveal {
  constructor({ platform = process.platform, env = process.env, launch: run = launch } = {}) {
    this.platform = platform
    this.env = env
    this.run = run
  }

  /** Whether this host can hand a path to a native file manager at all. */
  available() {
    if (this.platform === 'win32' || this.platform === 'darwin') return true
    // A Linux server with no display session has nothing to show the owner.
    return this.platform === 'linux' && Boolean(this.env.DISPLAY || this.env.WAYLAND_DISPLAY)
  }

  /** Reveal one existing local path; a file is selected inside its folder where the platform allows it. */
  async open(target, { select = false } = {}) {
    if (!this.available()) throw new Error(NO_DESKTOP)
    if (this.platform === 'win32') return this.run('explorer.exe', [select ? `/select,${target}` : target])
    if (this.platform === 'darwin') return this.run('open', select ? ['-R', target] : [target])
    // xdg-open has no "select this file"; its folder is the closest true answer.
    return this.run('xdg-open', [select ? dirname(target) : target])
  }
}

export { NO_DESKTOP }
