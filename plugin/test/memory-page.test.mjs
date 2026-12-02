// The memory surfaces the owner clicks: the project-memory page reads the projection's real field names and offers
// 忘掉; a card's prefill is not recorded as the owner's own typing; and notes above the composer only acknowledge what
// was actually shown. Source checks, because these paths render inside DSH's page.

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const slice = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)))

test('the project-memory page reads openLoops and now, and every line can be dropped', () => {
  const body = slice('function ProjectMemory(', 'function CardGroup(')
  assert.match(body, /memory\.openLoops/)
  assert.doesNotMatch(body, /memory\.open_loops/)
  assert.match(body, /memory\.now/)
  assert.match(body, /"memoryForget"/)
  assert.match(body, /text: item\.text/)
  assert.match(body, /忘掉：/)
})

test('a card prefill sent unchanged is not typed by the owner; editing it makes it theirs', () => {
  const composer = slice('function Composer(', 'const onKeyDown')
  assert.match(composer, /prefilled\.current/)
  assert.match(composer, /prefilled: prefilled\.current !== null/)
  assert.match(composer, /mira-projects:prefilled:/)
  assert.match(composer, /initial\.prefilled/, 'the mark survives leaving and returning to the conversation')
  assert.match(source, /typed: opts\?\.prefilled \? undefined : text/)
})

test('automatic notes acknowledge only the rows actually shown above the composer', () => {
  const notes = slice('function MiraMemoryNotes(', '// ---------------------------------------------------------------- 截图来问')
  assert.match(notes, /const visible = rows\.slice\(0, 3\)/)
  assert.match(notes, /const shown = visible\.map/)
  assert.doesNotMatch(notes, /const shown = rows\.map/)
  assert.match(notes, /const undoable = item => !\(item\.history\?\.length \|\| item\.kept\)/)
  assert.match(notes, /!kept \|\| undoable\(item\) \?/)
})