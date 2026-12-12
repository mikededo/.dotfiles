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
const sessionReset = '2026-12-13T11:00:00Z'
const weeklyReset = '2026-12-17T09:00:00Z'

function report(weekly: number, session = 0, fable = 0) {
  const limits = [
    { kind: 'session', model: null, resets_at: sessionReset, used_percent: session },
    { kind: 'weekly', model: null, resets_at: weeklyReset, used_percent: weekly },
    { kind: 'weekly', model: 'Fable', resets_at: weeklyReset, used_percent: fable }
  ]
  return JSON.stringify({ plans: [{ error: null, limits, plan: 'claude' }], schema_version: 1 })
}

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
  const usage = { authenticated: true, now: start, reads: 0, stdout: report(0) }
  t.mock.method(Date, 'now', () => usage.now)

  function session(id = 'claude-opus-5-5', available = ['gpt-6.2-sol']) {
    type Handler = (event: object, ctx: ExtensionContext) => unknown
    const handlers = new Map<string, Handler>()
    const notices: string[] = []
    const resumed: string[] = []
    const active = { aborted: false, errorMessage: '429', model: { id, provider: 'anthropic' } }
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
        hasConfiguredAuth: () => usage.authenticated
      },
      sessionManager: { getBranch: () => [{ message: { errorMessage: active.errorMessage, provider: 'anthropic', role: 'assistant', stopReason: 'error' }, type: 'message' }] },
      ui: { notify: (message: string) => notices.push(message) }
    } as unknown as ExtensionContext
    const pi: Partial<ExtensionAPI> = {
      async exec(command, args) {
        assert.equal(command, join(home, '.cargo', 'bin', 'lim'))
        assert.deepEqual(args, ['dev', 'usage', '--json'])
        usage.reads++
        return { code: 0, killed: false, stderr: '', stdout: usage.stdout, truncated: false }
      },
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
      get provider() {
        return provider
      },
      resumed
    }
  }
  return { session, usage }
}

test('a tool continuation hits the weekly cap; a fresh child inherits it until the later reset, then checks again', async (t) => {
  const { session, usage } = fixture(t)
  const lead = session()
  usage.stdout = report(90)
  await lead.emit('turn_start')
  await lead.emit('turn_start')
  assert.equal(lead.active.model.provider, 'anthropic')
  assert.equal(lead.notices.length, 1)
  assert.match(lead.notices[0], /90%/)
  usage.stdout = report(100, 100)
  await lead.emit('turn_start')
  assert.equal(lead.active.model.id, 'gpt-6.2-sol')
  usage.now = Date.parse(sessionReset)
  usage.stdout = report(0)
  const reads = usage.reads
  const child = session('claude-haiku-5-5')
  await child.emit('input', { source: 'rpc' })
  await child.emit('turn_start')
  assert.equal(child.active.model.id, 'gpt-6.2-sol')
  assert.equal(usage.reads, reads)
  usage.now = Date.parse(weeklyReset)
  const renewed = session()
  await renewed.emit('turn_start')
  assert.equal(renewed.active.model.provider, 'anthropic')
  assert.equal(usage.reads, reads + 1)
})

test('a Fable-only cap does not block Opus, and the session cap applies to both', async (t) => {
  const { session, usage } = fixture(t)
  usage.stdout = report(50, 20, 100)
  const fable = session('claude-fable-5-2', ['gpt-6.3-astra'])
  await fable.emit('turn_start')
  assert.equal(fable.active.model.id, 'gpt-6.3-astra')
  const opus = session()
  await opus.emit('turn_start')
  assert.equal(opus.active.model.provider, 'anthropic')
  usage.stdout = report(50, 100)
  await opus.emit('turn_start')
  assert.equal(opus.active.model.provider, 'openai-codex')
})

test('unverifiable usage never authorizes Claude, including when both fallback models are unavailable', async (t) => {
  const { session, usage } = fixture(t)
  for (const stdout of ['invalid', '{"schema_version":1,"plans":[{"plan":"claude","limits":[]}]}']) {
    usage.stdout = stdout
    const blocked = session('claude-opus-5-5', [])
    await blocked.emit('turn_start')
    assert.equal(blocked.active.aborted, true)
    const redirected = session()
    await redirected.emit('turn_start')
    assert.equal(redirected.active.model.id, 'gpt-6.2-sol')
  }
})

test('a model selected over RPC during the quota read must also fit its own allowance', async (t) => {
  const { session, usage } = fixture(t)
  const agent = session()
  usage.stdout = report(30, 0, 100)
  const turn = agent.emit('turn_start')
  agent.active.model = { id: 'claude-fable-5-2', provider: 'anthropic' }
  await turn
  assert.equal(agent.active.model.id, 'gpt-6.2-sol')
})

test('no Claude credentials routes the initial input before Pi checks auth', async (t) => {
  const { session, usage } = fixture(t)
  usage.authenticated = false
  const agent = session()
  await agent.emit('input')
  assert.equal(agent.active.model.id, 'gpt-6.2-sol')
  assert.equal(usage.reads, 0)
})

test('the selector confirms the actual model and the next turn switches before sending', async (t) => {
  const { session, usage } = fixture(t)
  usage.stdout = report(30, 0, 100)
  for (const source of ['cycle', 'set']) {
    const agent = session()
    const model = { id: 'claude-fable-5-2', provider: 'anthropic' }
    agent.active.model = model
    await agent.emit('model_select', { model, source })
    assert.equal(agent.active.model, model)
    assert.match(agent.notices[0], /Fable weekly exhausted/)
    await agent.emit('turn_start')
    assert.equal(agent.active.model.id, 'gpt-6.2-sol')
  }
})

test('split summaries, cache refreshes and retries are gated at the actual Claude transport', async (t) => {
  const { session, usage } = fixture(t)
  const agent = session()
  await agent.emit('session_start')
  const opus = agent.provider.getModels().find((model) => model.id.startsWith('claude-opus'))
  const fable = agent.provider.getModels().find((model) => model.id.startsWith('claude-fable'))
  assert.ok(opus && fable)
  agent.active.model = opus
  await agent.emit('session_before_compact')
  const context = normalizeContext({ messages: [] })
  const send = t.mock.fn(async () => Response.json({ error: { message: 'offline' } }, { status: 400 }))
  const options = { apiKey: 'fake', fetch: send }
  const history = await agent.provider.streamSimple(opus, context, options).result()
  assert.match(history.errorMessage ?? '', /offline/)
  usage.stdout = report(30, 0, 100)
  const warm = await agent.provider.streamSimple(fable, context, { ...options, maxTokens: 1 }).result()
  assert.match(warm.errorMessage ?? '', /Fable weekly exhausted/)
  assert.equal(agent.active.aborted, false)
  usage.stdout = report(100)
  const prefix = await agent.provider.streamSimple(opus, context, options).result()
  assert.match(prefix.errorMessage ?? '', /weekly exhausted/)
  assert.equal(send.mock.callCount(), 1)
  await agent.emit('session_compact_failed', { aborted: false, errorMessage: prefix.errorMessage })
  assert.equal(agent.active.model.id, 'gpt-6.2-sol')
})

test('tree navigation without entries never needs quota, but a retried summary must still have it', async (t) => {
  const { session, usage } = fixture(t)
  const agent = session('claude-opus-5-5', [])
  await agent.emit('session_start')
  const preparation = { entriesToSummarize: [], userWantsSummary: true }
  usage.stdout = report(100)
  assert.equal(await agent.emit('session_before_tree', { preparation }), undefined)
  assert.equal(usage.reads, 0)
  usage.stdout = report(50)
  await agent.emit('session_before_tree', { preparation: { ...preparation, entriesToSummarize: [{}] } })
  const model = agent.provider.getModels()[0]
  const context = normalizeContext({ messages: [] })
  const send = t.mock.fn(async () => Response.json({ error: { message: 'offline' } }, { status: 400 }))
  const options = { apiKey: 'fake', fetch: send }
  await agent.provider.stream(model, context, options).result()
  usage.stdout = report(100)
  const retry = await agent.provider.stream(model, context, options).result()
  assert.match(retry.errorMessage ?? '', /weekly exhausted/)
  assert.equal(send.mock.callCount(), 1)
})

test('out-of-band summaries and prompt cache warming respect the same pause', async (t) => {
  const { session, usage } = fixture(t)
  usage.stdout = report(100)
  assert.deepEqual(await session().emit('cache_warming_decision', { action: 'warm' }), { action: 'stop' })
  assert.deepEqual(await session().emit('session_before_compact'), { cancel: true })
  const tree = session()
  assert.equal(await tree.emit('session_before_tree', { preparation: { entriesToSummarize: [{}], userWantsSummary: true } }), undefined)
  assert.equal(tree.active.model.id, 'gpt-6.2-sol')
})

test('a late Fable block resumes on Sol without imposing the access-error pause on Opus', async (t) => {
  const { session, usage } = fixture(t)
  const agent = session('claude-fable-5-2')
  await agent.emit('session_start')
  await agent.emit('turn_start')
  usage.stdout = report(30, 0, 100)
  const fable = agent.provider.getModels().find((model) => model.id.startsWith('claude-fable'))
  assert.ok(fable)
  const send = t.mock.fn(async () => new Response(null, { status: 400 }))
  const blocked = await agent.provider.streamSimple(fable, normalizeContext({ messages: [] }), { apiKey: 'fake', fetch: send }).result()
  assert.equal(send.mock.callCount(), 0)
  assert.ok(blocked.errorMessage)
  agent.active.errorMessage = blocked.errorMessage
  await agent.emit('agent_settled', { aborted: false })
  assert.equal(agent.active.model.id, 'gpt-6.2-sol')
  assert.equal(agent.resumed.length, 1)
  const opus = session()
  await opus.emit('turn_start')
  assert.equal(opus.active.model.provider, 'anthropic')
})

test('an access error still resumes on Sol, but an aborted job never resumes', async (t) => {
  const { session } = fixture(t)
  const agent = session()
  await agent.emit('agent_settled', { aborted: true })
  assert.equal(agent.resumed.length, 0)
  await agent.emit('agent_settled', { aborted: false })
  assert.equal(agent.active.model.id, 'gpt-6.2-sol')
  assert.equal(agent.resumed.length, 1)
})
