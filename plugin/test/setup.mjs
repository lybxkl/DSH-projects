// Temporary folders must be canonical paths: the file store refuses a root that resolves somewhere else,
// and the default temporary folder on macOS sits behind a symlink (/var -> /private/var).
// Every test process also gets its own sandbox under the real system temporary folder; the detached
// helper waits until this process has really exited (releasing SQLite and other handles) before removing it.
import { realpathSync, mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const realTemp = realpathSync(tmpdir())
const sandbox = mkdtempSync(join(realTemp, 'mira-test-run-'))
process.env.TMPDIR = sandbox
process.env.TEMP = sandbox
process.env.TMP = sandbox

let cleaned = false
function cleanup() {
  if (cleaned) return
  try { rmSync(sandbox, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }) } catch {}
  cleaned = !existsSync(sandbox)
}
process.on('exit', cleanup)

try {
  const helper = spawn(
    process.execPath,
    [fileURLToPath(new URL('./temp-cleanup.mjs', import.meta.url)), sandbox, String(process.pid)],
    { detached: true, stdio: 'ignore', windowsHide: true }
  )
  helper.on('error', () => {})
  helper.unref()
} catch {}
