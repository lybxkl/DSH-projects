// Detached helper started by test/setup.mjs: wait for the test process to exit, then remove its sandbox.
import { existsSync, rmSync } from 'node:fs'
import { basename } from 'node:path'

const [dir, pidText] = process.argv.slice(2)
if (!dir || !basename(dir).startsWith('mira-test-run-')) process.exit(1)
const pid = Number(pidText)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
function alive(id) {
  if (!Number.isInteger(id) || id <= 0) return false
  try { process.kill(id, 0); return true } catch (error) { return error?.code === 'EPERM' }
}

while (alive(pid)) await sleep(100)
for (let attempt = 0; attempt < 50 && existsSync(dir); attempt += 1) {
  try { rmSync(dir, { recursive: true, force: true }) } catch {}
  if (existsSync(dir)) await sleep(100)
}
