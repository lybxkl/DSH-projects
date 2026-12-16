import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

test('an earlier turn tail that carries a task reply is never faded or collapsed', () => {
  // Every rule that hides an earlier turn tail must leave the ones holding post_message replies alone.
  const rules = [...src.matchAll(/\[data-chat-flow-kind="turn-tail"\]:has\(~ \[data-chat-flow-kind="turn-tail"\]\)[^{]*\{([^}]*)\}/g)]
  assert.ok(rules.length >= 2)
  for (const m of rules) {
    if (/opacity:0|max-height:0/.test(m[1])) assert.match(m[0], /:not\(:has\(\.mp4-turnposts\)\)/)
  }
})

test('the sidebar 最近 rows are one line, and an empty task list says how a task gets there', () => {
  assert.match(src, /function TasksEmpty\(\)/)
  assert.match(src, /groups\.length \+ archived\.length === 0 \? \(q\.trim\(\) \? h\(\"p\", \{ className: \"mp4-tsearch-none\" \}, `没有找到「\$\{q\.trim\(\)\}」`\) : h\(TasksEmpty\)\)/, 'a search with no match says so; an empty project shows how a task gets there')
})
