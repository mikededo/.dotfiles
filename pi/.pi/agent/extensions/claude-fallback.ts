import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'

import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

type Provider = NonNullable<ReturnType<ExtensionContext['modelRegistry']['getProvider']>>
type ChatModel = Parameters<Provider['stream']>[0]
const ORIGINAL_PROVIDER = Symbol.for('mikededo.claude-fallback.original')
const LOCAL_BLOCK = 'Pi blocked Claude before sending'
const FALLBACKS = ['gpt-6.2-sol', 'gpt-6.3-astra']
const ACCESS_PAUSE_MS = 60 * 60 * 1000
const ACCESS_ERROR = /rate.?limit|usage.?limit|(?<!\d)(?:401|403|429)(?!\d)|authentication|oauth|credential|permission_error|billing|credit balance/i

function lastAssistant(ctx: ExtensionContext) {
  const branch = ctx.sessionManager.getBranch()
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i]
    if (entry.type === 'message' && entry.message.role === 'assistant') {
      return entry.message
    }
  }
}

export default function claudeFallback(pi: ExtensionAPI) {
  const state = join(homedir(), '.pi', 'agent', 'claude-fallback.json')

  function pausedUntil(): number {
    try {
      const { until } = JSON.parse(readFileSync(state, 'utf8'))
      return Number.isFinite(until) ? until : 0
    } catch {
      return 0
    }
  }

  function pause(until: number, ctx: ExtensionContext) {
    if (!(until > Date.now()) || until <= pausedUntil()) {
      return
    }
    const pending = `${state}.${process.pid}`
    try {
      writeFileSync(pending, JSON.stringify({ until }), { mode: 0o600 })
      renameSync(pending, state)
    } catch {
      ctx.ui.notify('Could not save the Claude pause. Other sessions will not see it.', 'warning')
    }
  }

  function sharedPause() {
    const until = pausedUntil()
    return until > Date.now() ? `paused until ${new Date(until).toLocaleString()}` : undefined
  }

  async function switchModel(ctx: ExtensionContext, reason: string) {
    for (const id of FALLBACKS) {
      const model = ctx.modelRegistry.find('openai-codex', id)
      if (model && await pi.setModel(model).catch(() => false)) {
        ctx.ui.notify(`Claude unavailable (${reason}): switched to ${id}`, 'warning')
        return id
      }
    }
    ctx.ui.notify(`Claude blocked (${reason}). Neither Sol nor Astra is available.`, 'error')
  }

  // Pi's header hooks don't identify the request. The provider sees the actual model, including retries and cache refreshes.
  pi.on('session_start', (_event, ctx) => {
    const current: ({ [ORIGINAL_PROVIDER]?: Provider } & Provider) | undefined = ctx.modelRegistry.getProvider('anthropic')
    if (!current) {
      return
    }
    const original = current[ORIGINAL_PROVIDER] ?? current

    function guardedFetch(model: ChatModel, send = globalThis.fetch): typeof fetch {
      return (input, init) => {
        const reason = sharedPause()
        if (reason) {
          return Promise.resolve(Response.json({ error: { message: `${LOCAL_BLOCK} ${model.id}: ${reason}` } }, { status: 400 }))
        }
        return send(input, init)
      }
    }

    const guarded: { [ORIGINAL_PROVIDER]: Provider } & Provider = {
      ...original,
      [ORIGINAL_PROVIDER]: original,
      stream(model: ChatModel, context, options) {
        return original.stream(model, context, { ...options, fetch: guardedFetch(model, options?.fetch) })
      },
      streamSimple(model, context, options) {
        return original.streamSimple(model, context, { ...options, fetch: guardedFetch(model, options?.fetch) })
      }
    }
    pi.registerProvider(guarded)
  })

  // Pi checks the selected provider's credentials between input and turn_start.
  pi.on('input', async (_event, ctx) => {
    if (ctx.model?.provider === 'anthropic') {
      const reason = sharedPause() ?? (ctx.modelRegistry.hasConfiguredAuth(ctx.model) ? undefined : 'no Claude credentials')
      if (reason && !await switchModel(ctx, reason)) {
        return { action: 'handled' }
      }
    }
  })

  async function ensureAvailable(ctx: ExtensionContext) {
    const reason = ctx.model?.provider === 'anthropic' ? sharedPause() : undefined
    return !reason || Boolean(await switchModel(ctx, reason))
  }

  // Pi confirms the requested model after this hook, even if a handler changes it.
  pi.on('model_select', (event, ctx) => {
    const reason = event.model.provider === 'anthropic' ? sharedPause() : undefined
    if (reason && ctx.model === event.model) {
      ctx.ui.notify(`Claude unavailable (${reason}). Pi will try Sol or Astra before sending.`, 'warning')
    }
  })
  pi.on('turn_start', async (_event, ctx) => {
    if (!await ensureAvailable(ctx)) {
      ctx.abort()
    }
  })
  pi.on('session_before_tree', async (event, ctx) => {
    const { entriesToSummarize, userWantsSummary } = event.preparation
    if (userWantsSummary && entriesToSummarize.length > 0 && !await ensureAvailable(ctx)) {
      return { cancel: true }
    }
  })

  // Pi snapshots the compaction model before the hook, unlike tree navigation.
  pi.on('session_before_compact', async (_event, ctx) => {
    const reason = ctx.model?.provider === 'anthropic' ? sharedPause() : undefined
    if (reason) {
      await switchModel(ctx, reason)
      return { cancel: true }
    }
  })
  pi.on('session_compact_failed', async (event, ctx) => {
    const model = ctx.model
    if (!event.aborted && model?.provider === 'anthropic' && event.errorMessage?.includes(`${LOCAL_BLOCK} ${model.id}:`)) {
      await switchModel(ctx, 'Claude pause during compaction')
    }
  })
  pi.on('cache_warming_decision', (event, ctx) => {
    if (event.action === 'warm' && ctx.model?.provider === 'anthropic' && sharedPause()) {
      return { action: 'stop' }
    }
  })

  pi.on('agent_settled', async (event, ctx) => {
    if (event.aborted || ctx.model?.provider !== 'anthropic') {
      return
    }
    const message = lastAssistant(ctx)
    if (message?.provider !== 'anthropic' || message.stopReason !== 'error') {
      return
    }
    const error = message.errorMessage ?? ''
    const blocked = error.includes(LOCAL_BLOCK)
    if (!blocked) {
      if (!ACCESS_ERROR.test(error)) {
        return
      }
      pause(Date.now() + ACCESS_PAUSE_MS, ctx)
    }
    const id = await switchModel(ctx, blocked ? 'shared pause' : 'access error')
    if (id) {
      pi.sendUserMessage(`This Pi session switched from Claude to openai-codex/${id}. Continue the task from where it stopped.`)
    }
  })

  pi.registerCommand('claude-fallback', {
    description: 'Show the shared Claude pause or clear it with off.',
    handler: async (args, ctx) => {
      if (args.trim() === 'off') {
        rmSync(state, { force: true })
        ctx.ui.notify('Claude pause cleared.', 'info')
        return
      }
      const paused = sharedPause()
      ctx.ui.notify(paused ? `Claude ${paused}` : 'No shared Claude pause.', 'info')
    }
  })
}
