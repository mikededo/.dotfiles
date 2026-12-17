import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'
import type { TestContext } from 'node:test'

import { normalizeContext } from '@earendil-works/pi-ai'
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'

import claudeFallback from '../extensions/claude-fallback.ts'

const start = Date.parse('2026-12-13T09:00:00Z')
const claudeId = 'claude-opus-5-5'
const solId = 'gpt-6.2-sol'

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'pi-claude-'))
  const original = process.env.HOME
  mkdirSync(join(home, '.pi', 'agent'), { recursive: true })
  process.env.HOME = home
  t.after(() => {
    if (original === undefined) {
      delete process.env.HOME
    } else {
      process.env.HOME = original
    }
    rmSync(home, { force: true, recursive: true })
  })
  const runtime = { authenticated: true, now: start }
  t.mock.method(Date, 'now', () => runtime.now)
  const exec = t.mock.fn(async () => ({
    code: 0,
    killed: false,
    stderr: '',
    stdout: '{"schema_version":1,"plans":[{"plan":"claude","error":"HTTP 429, retry later","limits":[]}]}',
    truncated: false
  }))
  const send = t.mock.fn(async () => Response.json({ error: { message: 'test transport reached' } }, { status: 400 }))
  const context = normalizeContext({ messages: [] })

  function session(available = [solId]) {
    type Handler = (event: object, ctx: ExtensionContext) => unknown
    const handlers = new Map<string, Handler>()
    const notices: string[] = []
    const resumed: string[] = []
    const claude = { id: claudeId, provider: 'anthropic' }
    const active = { aborted: false, errorMessage: '429', model: claude }
    let provider: NonNullable<ReturnType<ExtensionContext['modelRegistry']['getProvider']>> = anthropicProvider()
    const ctx = {
      abort() {
        active.aborted = true
      },
      get model() {
        return active.model
      },
      modelRegistry: {
        find: (provider: string, modelId: string) => ({ id: modelId, provider }),
        getProvider: () => provider,
        hasConfiguredAuth: () => runtime.authenticated
      },
      sessionManager: { getBranch: () => [{ message: { errorMessage: active.errorMessage, provider: 'anthropic', role: 'assistant', stopReason: 'error' }, type: 'message' }] },
      ui: { notify: (message: string) => notices.push(message) }
    } as unknown as ExtensionContext
    const pi: Partial<ExtensionAPI> = {
      exec,
      on(name: string, handler: unknown) {
        handlers.set(name, handler as Handler)
        return () => handlers.delete(name)
      },
      registerCommand() {},
      registerProvider(next) {
        assert.notEqual(typeof next, 'string')
        if (typeof next !== 'string') {
          provider = next
        }
      },
      sendUserMessage(text) {
        assert.equal(typeof text, 'string')
        resumed.push(String(text))
      },
      async setModel(model) {
        if (!available.includes(model.id)) {
          return false
        }
        active.model = model
        return true
      }
    }
    claudeFallback(pi as ExtensionAPI)
    return {
      active,
      async emit(name: string, event = {}) {
        const handler = handlers.get(name)
        assert.ok(handler)
        return handler(event, ctx)
      },
      notices,
      async request(method: 'stream' | 'streamSimple') {
        const model = provider.getModels().find((candidate) => candidate.id === claudeId)
        assert.ok(model)
        return provider[method](model, context, { apiKey: 'fake', fetch: send }).result()
      },
      resumed
    }
  }
  return { exec, runtime, send, session }
}

test('Claude sends prompts and background requests without looking up subscription usage', async (t) => {
  const { exec, send, session } = fixture(t)
  const agent = session()
  await agent.emit('session_start')
  await agent.emit('model_select', { model: agent.active.model, source: 'set' })
  for (const method of ['streamSimple', 'stream'] as const) {
    await agent.emit('input', { source: 'rpc' })
    await agent.emit('turn_start')
    const result = await agent.request(method)
    assert.match(result.errorMessage ?? '', /test transport reached/)
    assert.equal(agent.active.model.provider, 'anthropic')
  }
  assert.equal(await agent.emit('session_before_compact'), undefined)
  assert.equal(await agent.emit('session_before_tree', { preparation: { entriesToSummarize: [{}], userWantsSummary: true } }), undefined)
  assert.equal(await agent.emit('cache_warming_decision', { action: 'warm' }), undefined)
  assert.equal(send.mock.callCount(), 2)
  assert.equal(exec.mock.callCount(), 0)
})

test('a Claude access error resumes on Sol and pauses other Claude sessions for an hour', async (t) => {
  const { runtime, session } = fixture(t)
  const lead = session()
  await lead.emit('agent_settled', { aborted: true })
  assert.equal(lead.resumed.length, 0)
  await lead.emit('agent_settled', { aborted: false })
  assert.equal(lead.active.model.id, solId)
  assert.equal(lead.resumed.length, 1)

  const child = session(['gpt-6.3-astra'])
  await child.emit('input', { source: 'rpc' })
  assert.equal(child.active.model.id, 'gpt-6.3-astra')
  runtime.now = Date.parse('2026-12-13T10:00:00Z')
  const renewed = session()
  await renewed.emit('turn_start')
  assert.equal(renewed.active.model.provider, 'anthropic')
})

test('no Claude credentials routes the initial input before Pi checks auth', async (t) => {
  const { runtime, session } = fixture(t)
  runtime.authenticated = false
  const agent = session()
  await agent.emit('input')
  assert.equal(agent.active.model.id, solId)
})

test('the selector reports a shared pause without changing the model until the next turn', async (t) => {
  const { session } = fixture(t)
  await session().emit('agent_settled', { aborted: false })
  const agent = session()
  const model = agent.active.model
  await agent.emit('model_select', { model, source: 'cycle' })
  assert.equal(agent.active.model, model)
  assert.match(agent.notices[0], /paused until/)
  await agent.emit('turn_start')
  assert.equal(agent.active.model.id, solId)

  const noFallback = session([])
  await noFallback.emit('turn_start')
  assert.equal(noFallback.active.aborted, true)
})

test('a pause discovered after compaction starts blocks both Claude transports and still falls back', async (t) => {
  const { send, session } = fixture(t)
  const agent = session()
  await agent.emit('session_start')
  assert.equal(await agent.emit('session_before_compact'), undefined)
  await session().emit('agent_settled', { aborted: false })
  const first = await agent.request('stream')
  const retry = await agent.request('streamSimple')
  assert.match(first.errorMessage ?? '', /paused until/)
  assert.match(retry.errorMessage ?? '', /paused until/)
  assert.equal(send.mock.callCount(), 0)
  await agent.emit('session_compact_failed', { aborted: false, errorMessage: retry.errorMessage })
  assert.equal(agent.active.model.id, solId)
})

test('a locally blocked request does not extend an existing pause', async (t) => {
  const { runtime, session } = fixture(t)
  const agent = session()
  await agent.emit('session_start')
  await session().emit('agent_settled', { aborted: false })
  runtime.now = Date.parse('2026-12-13T09:30:00Z')
  const blocked = await agent.request('streamSimple')
  assert.match(blocked.errorMessage ?? '', /paused until/)
  agent.active.errorMessage = blocked.errorMessage ?? ''
  await agent.emit('agent_settled', { aborted: false })
  assert.equal(agent.active.model.id, solId)
  assert.equal(agent.resumed.length, 1)
  runtime.now = Date.parse('2026-12-13T10:00:00Z')
  const renewed = session()
  await renewed.emit('turn_start')
  assert.equal(renewed.active.model.provider, 'anthropic')
})

test('an active pause stops background work but permits navigation without summaries', async (t) => {
  const { session } = fixture(t)
  await session().emit('agent_settled', { aborted: false })
  assert.deepEqual(await session().emit('cache_warming_decision', { action: 'warm' }), { action: 'stop' })
  assert.deepEqual(await session().emit('session_before_compact'), { cancel: true })
  const tree = session()
  assert.equal(await tree.emit('session_before_tree', { preparation: { entriesToSummarize: [], userWantsSummary: true } }), undefined)
  assert.equal(tree.active.model.provider, 'anthropic')
  assert.equal(await tree.emit('session_before_tree', { preparation: { entriesToSummarize: [{}], userWantsSummary: true } }), undefined)
  assert.equal(tree.active.model.id, solId)
})
