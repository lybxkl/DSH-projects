import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

function clientCss(source) {
  const marker = 'const CSS = `'
  const start = source.indexOf(marker)
  assert.ok(start >= 0)
  const body = start + marker.length
  const end = source.indexOf('\n`;', body)
  assert.ok(end > body)
  return source.slice(body, end)
}

test('project chat leaves native turn footers in normal flow so hovering words cannot move the messages below', () => {
  // Regression: plugin CSS folded earlier turn footers (max-height 0, margin-top 0, opacity 0) and
  // expanded the next footer on assistant-step hover (max-height 48px, margin-top 12px). Messages
  // under the hovered words jumped down 44px and back up when the pointer left. Do not hide,
  // collapse or hover-expand DSH's turn-tail in plugin CSS; let DSH keep its own geometry.
  assert.doesNotMatch(src, /turn-tail/, 'turn footers stay in DSH native layout; no collapse, fade or hover-expanding rule may return')
  const css = clientCss(src).replace(/\/\*[\s\S]*?\*\//g, '')
  for (const rule of css.matchAll(/([^{}]+:hover[^{}]*)\{([^}]*)\}/g)) {
    if (/assistant-step|turn-tail|\[data-chat-flow/.test(rule[1])) {
      assert.doesNotMatch(rule[2], /(?:^|;)\s*(?:max-height|height|margin(?:-[a-z]+)?|padding(?:-[a-z]+)?|display|overflow|position|top|bottom)\s*:/, 'hover must not change chat layout: ' + rule[0].slice(0, 140))
    }
  }
})

test('CSS block comments close only at the end of their line so theme rules are not swallowed', () => {
  const css = clientCss(src)
  for (const comment of css.matchAll(/\/\*[\s\S]*?\*\//g)) {
    const after = css.slice(comment.index + comment[0].length).split('\n')[0]
    assert.equal(after.trim(), '', 'a */ inside a comment closes it early and corrupts the following rule: ' + comment[0].slice(-120))
  }
})

test('workbench dialogs keep an opaque theme surface instead of relying on an unparsed variable block', () => {
  const css = clientCss(src).replace(/\/\*[\s\S]*?\*\//g, '')
  for (const variable of ['--mp4-bg-layer', '--mp4-bg', '--mp4-fg', '--mp4-line', '--mp4-radius-dialog']) {
    assert.match(css, new RegExp(variable + ':'), variable + ' must be declared outside comments')
  }
  assert.match(css, /\.mp-trace-dialog,\.mp-observation-dialog,\.mp-handoff-dialog,\.mp-connectors-dialog\{[^}]*background:var\(--mp4-bg-layer\)/)
})
test('the sidebar 最近 rows are one line, and an empty task list says how a task gets there', () => {
  assert.match(src, /function TasksEmpty\(\)/)
  assert.match(src, /groups\.length \+ archived\.length === 0 \? \(q\.trim\(\) \? h\(\"p\", \{ className: \"mp4-tsearch-none\" \}, `没有找到「\$\{q\.trim\(\)\}」`\) : h\(TasksEmpty\)\)/, 'a search with no match says so; an empty project shows how a task gets there')
})
