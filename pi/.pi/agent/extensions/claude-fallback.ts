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
const WARNING_PERCENT = 90
const LIMIT_PERCENT = 100
const ACCESS_ERROR = /rate.?limit|usage.?limit|(?<!\d)(?:401|403|429)(?!\d)|authentication|oauth|credential|permission_error|billing|credit balance/i

function claudeLimits(stdout: string) {
  const report = JSON.parse(stdout)
  const plan = report.plans?.find((item: { plan: string }) => item.plan === 'claude')
  const rows: unknown = plan?.limits
  if (report.schema_version !== 1 || plan?.error || !Array.isArray(rows)) {
    throw new Error('Missing Claude usage')
  }
  const limits = rows.map((row: Record<string, unknown>) => {
    const { kind, model, resets_at: reset, used_percent: percent } = row
    if (typeof kind !== 'string' || (model !== null && typeof model !== 'string') || typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0) {
      throw new Error('Invalid Claude usage')
    }
    return { kind, model, percent, until: typeof reset === 'string' ? Date.parse(reset) : 0 }
  })
  for (const kind of ['session', 'weekly']) {
    if (!limits.some((limit) => limit.kind === kind && limit.model === null)) {
      throw new Error('Incomplete Claude usage')
    }
  }
  return limits
}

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
  const lim = join(homedir(), '.cargo', 'bin', 'lim')
  const warned = new Set<string>()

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
      ctx.ui.notify('Could not save the Claude pause. Other sessions must check usage independently.', 'warning')
    }
  }

  function sharedPause() {
    const until = pausedUntil()
    return until > Date.now() ? `paused until ${new Date(until).toLocaleString()}` : undefined
  }

  async function blockReason(ctx: ExtensionContext, fixedModel?: ExtensionContext['model']): Promise<string | undefined> {
    if ((fixedModel ?? ctx.model)?.provider !== 'anthropic') {
      return
    }
    const paused = sharedPause()
    if (paused) {
      return paused
    }
    try {
      const result = await pi.exec(lim, ['dev', 'usage', '--json'], { cwd: homedir(), timeout: 6000 })
      const model = fixedModel ?? ctx.model
      if (model?.provider !== 'anthropic') {
        return
      }
      if (result.code !== 0 || result.killed) {
        return 'usage check failed'
      }
      const limits = claudeLimits(result.stdout)
      const blocked = []
      for (const limit of limits) {
        if (limit.model && !model.id.toLowerCase().includes(limit.model.toLowerCase())) {
          continue
        }
        const name = limit.model ? `${limit.model} ${limit.kind}` : limit.kind
        const reset = limit.until > Date.now() ? ` until ${new Date(limit.until).toLocaleString()}` : ''
        if (limit.percent >= LIMIT_PERCENT) {
          if (!limit.model) {
            pause(limit.until, ctx)
          }
          blocked.push(`${name} exhausted${reset}`)
        } else if (limit.percent >= WARNING_PERCENT) {
          const key = `${name}:${limit.until}`
          if (!warned.has(key)) {
            warned.add(key)
            ctx.ui.notify(`Claude ${name}: ${limit.percent}% used${reset}`, 'warning')
          }
        }
      }
      return blocked.join(', ') || sharedPause()
    } catch {
      return 'cannot verify subscription usage'
    }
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
      return async (input, init) => {
        const reason = await blockReason(ctx, model)
        if (reason) {
          return Response.json({ error: { message: `${LOCAL_BLOCK} ${model.id}: ${reason}` } }, { status: 400 })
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
    const reason = await blockReason(ctx)
    return !reason || ctx.model?.provider !== 'anthropic' || Boolean(await switchModel(ctx, reason))
  }

  // Pi confirms the requested model after this hook, even if a handler changes it.
  pi.on('model_select', async (event, ctx) => {
    if (event.model.provider !== 'anthropic') {
      return
    }
    const reason = await blockReason(ctx, event.model)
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
    const model = ctx.model
    if (model?.provider !== 'anthropic') {
      return
    }
    const reason = await blockReason(ctx, model)
    if (reason) {
      if (ctx.model === model) {
        await switchModel(ctx, reason)
      }
      return { cancel: true }
    }
  })
  pi.on('session_compact_failed', async (event, ctx) => {
    const model = ctx.model
    if (!event.aborted && model?.provider === 'anthropic' && event.errorMessage?.includes(`${LOCAL_BLOCK} ${model.id}:`)) {
      await switchModel(ctx, 'quota check during compaction')
    }
  })
  pi.on('cache_warming_decision', async (event, ctx) => {
    if (event.action === 'warm' && await blockReason(ctx)) {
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
    const id = await switchModel(ctx, blocked ? 'quota check' : 'access error')
    if (id) {
      pi.sendUserMessage(`This Pi session switched from Claude to openai-codex/${id}. Continue the task from where it stopped.`)
    }
  })

  pi.registerCommand('claude-fallback', {
    description: 'Show the shared Claude pause or clear it with off. Quota checks stay enabled.',
    handler: async (args, ctx) => {
      if (args.trim() === 'off') {
        rmSync(state, { force: true })
        ctx.ui.notify('Claude pause cleared. Usage will be checked before the next request.', 'info')
        return
      }
      const paused = sharedPause()
      ctx.ui.notify(paused ? `Claude ${paused}` : 'No shared pause. Claude usage is checked before each turn.', 'info')
    }
  })
}
