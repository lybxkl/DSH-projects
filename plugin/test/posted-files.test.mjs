import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
function loadClient() {
  let client
  const React = {
    Fragment: 'Fragment',
    createElement(type, props, ...children) { return typeof type === 'function' ? type({ ...(props || {}), children: children.length <= 1 ? children[0] : children }) : { type, props: props || {}, children } },
    useState: value => [typeof value === 'function' ? value() : value, () => {}],
    useEffect() {}, useLayoutEffect() {}, useSyncExternalStore() {},
    useRef: value => ({ current: value }), useMemo: fn => fn(), useCallback: fn => fn,
  }
  const required = { react: React, '@deepseek-ai/dsh-client-ui-primitives': {} }
  runInNewContext(source, { window: { __ModuleLoader__: { load(definition) { client = definition.factory(name => required[name] || {}) } } } })
  return client
}
const client = loadClient()
const flatten = nodes => nodes.flat(Infinity).filter(node => node !== null && node !== undefined && node !== false)
const textOf = node => typeof node === 'string' ? node : Array.isArray(node) ? node.map(textOf).join('') : node && Array.isArray(node.children) ? node.children.map(textOf).join('') : ''
const walk = (node, out = []) => { if (!node || typeof node !== 'object') return out; out.push(node); for (const child of flatten(node.children || [])) walk(child, out); return out }

test('delivered files are shown as chips named by file name, with the full path kept in the tooltip', () => {
  const files = [
    'deliverables/京东仓已发出订单统计_20261222/京东仓已发出订单统计报告_20261222.md',
    'deliverables/京东仓已发出订单统计_20261222/京东仓已发出订单统计_20261222.xlsx',
    'deliverables/京东仓已发出订单统计_20261222/京东仓已发出订单明细_全商品_20261222.csv',
    'deliverables/京东仓已发出订单统计_20261222/家庭机主机已发出订单核对明细_20261222.csv',
  ]
  const project = { id: 'p_1', files: [
    { id: 'f_md', path: files[0], revision: 1 },
    { id: 'f_xlsx', path: files[1].replace(/\//g, '\\'), revision: 2 },
    { id: 'f_csv', path: './' + files[2], revision: 1 },
  ] }
  const tree = client.DeliveredFiles({ files, project })
  const nodes = walk(tree)
  const chips = nodes.filter(n => typeof n.props?.className === 'string' && n.props.className.split(' ').includes('mp4-posted-file'))
  assert.equal(chips.length, 4, 'one chip per delivered file')
  assert.deepEqual(chips.map(chip => textOf(chip)), ['京东仓已发出订单统计报告_20261222.md', '京东仓已发出订单统计_20261222.xlsx', '京东仓已发出订单明细_全商品_20261222.csv', '家庭机主机已发出订单核对明细_20261222.csv'])
  assert.deepEqual(chips.map(chip => chip.props.title), files, 'the full path stays available on hover')
  const visible = textOf(tree)
  for (const dir of ['deliverables/', '京东仓已发出订单统计_20261222/']) assert.ok(!visible.includes(dir), 'the repeating folder is not printed on every row: ' + dir)
  assert.ok(visible.includes('交付文件（4）'))
  assert.deepEqual(chips.map(chip => chip.props.className), ['mp4-posted-file mp4-ft-doc', 'mp4-posted-file mp4-ft-sheet', 'mp4-posted-file mp4-ft-sheet', 'mp4-posted-file mp4-ft-sheet'])
  for (const chip of chips) assert.equal(nodes.find(n => n.type === 'svg' && n.props?.width === 15 && flatten(chip.children).includes(n))?.type, 'svg', 'each chip carries a 15px type icon')
})

test('a delivered file the project snapshot knows becomes a preview button; unknown ones stay plain text', () => {
  const path = 'out/report.md'
  const file = { id: 'f_1', path, revision: 3 }
  const withProject = walk(client.DeliveredFiles({ files: [path, 'out/unknown.csv'], project: { id: 'p_1', files: [file] } }))
  const chips = withProject.filter(n => typeof n.props?.className === 'string' && n.props.className.split(' ').includes('mp4-posted-file'))
  assert.equal(chips[0].type, 'button')
  assert.equal(chips[0].props.type, 'button')
  assert.equal(chips[0].props['aria-label'], '预览 report.md')
  assert.equal(typeof chips[0].props.onClick, 'function')
  assert.equal(chips[1].type, 'span', 'no fabricated link when the published file is not in the snapshot')
  assert.equal(chips[1].props.title, 'out/unknown.csv')
  const withoutProject = walk(client.DeliveredFiles({ files: [path] }))
  assert.ok(withoutProject.filter(n => n.props?.className === 'mp4-posted-file').every(n => n.type === 'span'))
  assert.equal(client.DeliveredFiles({ files: [] }), null)
})

test('delivered path lookup normalises slashes, trims and picks the newest published revision', () => {
  assert.equal(client.deliveredPathKey(' .\\out//report.md '), 'out/report.md')
  const older = { id: 'f_old', path: 'out/report.md', revision: 2 }
  const newer = { id: 'f_new', path: 'out/report.md', revision: 5 }
  assert.equal(client.deliveredFileRecord('out\\report.md', { files: [older, newer] }), newer)
  assert.equal(client.deliveredFileRecord('out/report.md', { files: [older] }), older)
  assert.equal(client.deliveredFileRecord('out/other.md', { files: [older, newer] }), null)
  assert.equal(client.deliveredFileRecord('', { files: [older] }), null)
  assert.equal(client.deliveredFileRecord('out/report.md', null), null)
  assert.equal(client.deliveredFileRecord('out/report.md', { files: 'broken' }), null)
})

test('the session tail passes the task\'s project to the file chips and styles them as compact one-line pills', () => {
  assert.match(source, /const posts = useTurnPosts\(turn, sessionId\);\s*\/\/[^\n]*\n\s*const task = useTaskOf\(sessionId\);\s*if \(!turn/)
  assert.match(source, /h\(DeliveredFiles, \{ files: p\.files, project: task\.project \}\)/)
  assert.match(source, /\.mp4-posted-files\{[^}]*flex-wrap:wrap/)
  assert.match(source, /\.mp4-posted-file\{[^}]*display:inline-flex[^}]*border-radius:8px/)
  assert.match(source, /\.mp4-posted-file-name\{[^}]*text-overflow:ellipsis;white-space:nowrap\}/)
  assert.match(source, /\.mp4-posted-file>svg\{[^}]*var\(--ft-tone\)/)
  assert.doesNotMatch(source, /\.mp4-posted-file\{[^}]*overflow-wrap:anywhere/)
})
