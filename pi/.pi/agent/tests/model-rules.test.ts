import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

test('DeepSeek rules refresh on each request and leave other models alone', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'pi-rules-'))
  t.after(() => rmSync(home, { force: true, recursive: true }))
  const original = process.env.HOME
  t.after(() => {
    process.env.HOME = original
  })
  process.env.HOME = home
  const { default: modelRules } = await import('../extensions/model-rules.ts')
  const dir = join(home, 'Documents/personal/vault/principles/models')
  mkdirSync(dir, { recursive: true })
  const head = { role: 'system', sections: { other: 'keep' }, toolsAdded: [{ name: 'read' }] }
  const messages = [head, { content: 'task', role: 'user' }]
  const notify = t.mock.fn()
  type Handler = (event: unknown, ctx: unknown) => { messages: unknown[] } | undefined
  let start: Handler
  modelRules({ on(name: string, handler: Handler) {
    assert.equal(name, 'context_with_system')
    start = handler
  } } as ExtensionAPI)
  const run = (id: string) => start({ messages }, { model: { id }, ui: { notify } })?.messages ?? messages
  const file = join(dir, 'deepseek.md')
  for (const text of ['original', 'updated']) {
    writeFileSync(file, text)
    assert.deepEqual(run('deepseek-v4.1-flash'), [
      { ...head, sections: { model_rules: `<model_rules>\n${text}\n</model_rules>`, other: 'keep' } },
      messages[1]
    ])
    assert.equal(run('gpt-6.2-sol'), messages)
    assert.deepEqual(head.sections, { other: 'keep' })
  }
  rmSync(file)
  assert.equal(run('deepseek-v4-pro'), messages)
  assert.equal(notify.mock.callCount(), 1)
})
