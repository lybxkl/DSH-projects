// 2026-12-15: computer_look refuses on a model that cannot see pictures, and asks the computer only otherwise.
import test from "node:test"
import assert from "node:assert/strict"
import { addComputerTools } from "../lib/computer-tools.js"

function setup(model, extra = {}) {
  const tools = {}, asked = []
  const computers = {
    textOnly: new Set(["doudou-ds"]),
    get: () => ({ id: "pc1", name: "Mac" }), info: () => ({ screen: true, folders: [] }), connected: () => true,
    request: async (place, op) => { asked.push(op); return { ok: true, data: { data: Buffer.from("x").toString("base64"), type: "image/jpeg", width: 10, height: 10 } } },
  }
  const project = { id: "p1", name: "测试", threads: new Map([["t1", { computer: "pc1" }]]), computers: new Map() }
  addComputerTools({
    add: (_who, def) => { tools[def.name] = def }, caller: () => ({ project, key: "w:t1" }), platform: () => {},
    computers, actions: {}, files: {}, attachments: () => ({ saveImage: async () => ({ id: "img" }) }), modelOf: () => model, ...extra, TEXT: {},
  })
  return { look: tools.computer_look, asked }
}

test("a model that cannot see pictures is told to switch, and the screen is not taken", async () => {
  const { look, asked } = setup({ provider: "doudou-ds", model: "deepseek-v4.1-flash" })
  await assert.rejects(look.execute({}, { agent: { id: "a" } }), /看不了图.*Gemini 3\.8 Flash/)
  assert.deepEqual(asked, [])
})

test("a model that can see pictures gets the screen", async () => {
  const { look, asked } = setup({ provider: "google", model: "gemini-3.8-flash" })
  const out = await look.execute({}, { agent: { id: "a" } })
  assert.match(out.text, /Mac/)
  assert.deepEqual(asked, ["look"])
})

test("with no model known, nothing changes", async () => {
  const { look, asked } = setup(null)
  await look.execute({}, { agent: { id: "a" } })
  assert.deepEqual(asked, ["look"])
})
test("the actual route being unable to see images blocks even without a configured provider list", async () => {
  const { look, asked } = setup(null, { modelSupport: async () => ({ provider: "other", model: "text-only-model", canSeeImages: false }) })
  await assert.rejects(look.execute({}, { agent: { id: "a" } }), /text-only-model.*看不了图.*Gemini 3\.8 Flash/)
  assert.deepEqual(asked, [])
})

test("a route that can see images is allowed when it is not in the explicit text-only provider list", async () => {
  const { look, asked } = setup({ provider: "other", model: "vision-model" }, { modelSupport: async () => ({ provider: "other", model: "vision-model", canSeeImages: true }) })
  await look.execute({}, { agent: { id: "a" } })
  assert.deepEqual(asked, ["look"])
})

test("an unknown or failed capability lookup keeps the old provider-list behaviour", async () => {
  const { look, asked } = setup({ provider: "other", model: "vision-model" }, { modelSupport: async () => { throw Error("catalogue offline") } })
  await look.execute({}, { agent: { id: "a" } })
  assert.deepEqual(asked, ["look"])
})
test("a known vision route is allowed even when the global default provider is on the text-only list", async () => {
  const { look, asked } = setup({ provider: "doudou-ds", model: "deepseek-v4.1-flash" }, { modelSupport: async () => ({ provider: "google", model: "gemini-3.8-flash", canSeeImages: true }) })
  await look.execute({}, { agent: { id: "a" } })
  assert.deepEqual(asked, ["look"])
})
