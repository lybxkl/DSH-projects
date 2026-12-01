import test from 'node:test'
import assert from 'node:assert/strict'
import { registerRoutes, FILE_PATH } from '../lib/http.js'
import { inlineMimeFor } from '../lib/files.js'

function routeFor(path, bytes) {
  const routes = new Map()
  registerRoutes(
    { connection: { fetch: { register(definition) { routes.set(definition.path, definition.fetch);return () => routes.delete(definition.path) } } } },
    { store: { rev: 0, onChange: () => () => {} }, driver: {}, files: { read: async () => ({ file: { path }, bytes }) } }
  )
  return (query = '', headers = {}) => routes.get(FILE_PATH)(new Request('http://fixture/api/mira-projects/file?projectId=p&fileId=f' + query, { headers }))
}

test('delivery media streams inline with its real type and seeks by byte range', async () => {
  const read = routeFor('成片.mp4', Buffer.from('0123456789'))
  const full = await read('&inline=1')
  assert.equal(full.status, 200)
  assert.equal(full.headers.get('content-type'), 'video/mp4')
  assert.equal(full.headers.get('content-disposition'), 'inline')
  assert.equal(full.headers.get('accept-ranges'), 'bytes')
  assert.equal(await full.text(), '0123456789')
  const part = await read('&inline=1', { range: 'bytes=2-5' })
  assert.equal(part.status, 206)
  assert.equal(part.headers.get('content-range'), 'bytes 2-5/10')
  assert.equal(await part.text(), '2345')
  const tail = await read('&inline=1', { range: 'bytes=-3' })
  assert.equal(tail.status, 206);assert.equal(await tail.text(), '789')
  const impossible = await read('&inline=1', { range: 'bytes=20-' })
  assert.equal(impossible.status, 416)
  assert.equal(impossible.headers.get('content-range'), 'bytes */10')
})

test('downloads stay attachments, and only renderable media is ever served inline', async () => {
  const video = routeFor('成片.mp4', Buffer.from('video'))
  const download = await video()
  assert.equal(download.headers.get('content-type'), 'application/octet-stream')
  assert.match(download.headers.get('content-disposition'), /^attachment;/)
  const html = await routeFor('index.html', Buffer.from('<p>hi</p>'))('&inline=1')
  assert.equal(html.headers.get('content-type'), 'application/octet-stream')
  assert.match(html.headers.get('content-disposition'), /^attachment;/, 'HTML is never inline')
  const svg = await routeFor('logo.svg', Buffer.from('<svg/>'))('&inline=1')
  assert.equal(svg.headers.get('content-type'), 'application/octet-stream', 'SVG is never inline either')
  assert.equal(inlineMimeFor('notes.md'), null)
  assert.equal(inlineMimeFor('video.MP4'), 'video/mp4')
  assert.equal(inlineMimeFor('voice.m4a'), 'audio/mp4')
  assert.equal(inlineMimeFor('voice.oga'), 'audio/ogg')
  assert.equal(inlineMimeFor('slides.pdf'), 'application/pdf')
  assert.equal(inlineMimeFor('cover.png'), 'image/png')
  assert.equal(inlineMimeFor('story.mov'), 'video/quicktime')
})