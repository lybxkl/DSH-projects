import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ProjectStore } from '../lib/store.js'
import { ensureHub } from '../lib/hub.js'
import { Connectors } from '../lib/connectors.js'
import { FileBlobs } from '../lib/files.js'
import { SourceRetention } from '../lib/source-retention.js'
import { Observations } from '../lib/observations.js'

test('startup services construct where the host has no uid and no flock', async t => {
  const root = mkdtempSync(join(tmpdir(), 'mira-startup-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ProjectStore(join(root, 'projects'), { warn() {} });store.load()
  const hubStore = new ProjectStore(join(root, 'hub'), { warn() {} });hubStore.load();ensureHub(hubStore)
  const connectors = new Connectors(hubStore, { configs: [], root: join(root, 'connector-state') })
  t.after(() => connectors.close())
  const blobs = new FileBlobs(join(root, 'blobs'))
  await blobs.initialize()
  await blobs.withLock(async () => {})
  const retention = new SourceRetention(hubStore, store)
  new Observations(hubStore, store, { root: join(root, 'obs'), retention })
  assert.deepEqual(connectors.snapshot().items, [])
  assert.deepEqual(await blobs.listObjects(), [])
})