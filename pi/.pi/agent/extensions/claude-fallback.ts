import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'

import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const FALLBACK = { id: 'gpt-6.2-sol', provider: 'openai-codex' }
const FALLBACK_NOTICE = `This Pi session switched from Claude to ${FALLBACK.provider}/${FALLBACK.id}.`
const STATE = join(homedir(), '.pi', 'agent', 'claude-fallback.json')
const PAUSE_MS = 60 * 60 * 1000
// Errors left after Pi's own retries that mean "no access". Overloaded and invalid requests are not access problems.
export const ACCESS_ERROR = /rate.?limit|usage.?limit|(?<!\d)(?:401|403|429)(?!\d)|authentication|oauth|credential|permission_error|billing|credit balance/i

type Assistant = { role: 'assistant', provider: string, stopReason: string, errorMessage?: string }

const pausedUntil = () => {
  try {
    return Number(JSON.parse(readFileSync(STATE, 'utf8')).until) || 0
  } catch {
    return 0
  }
}

const lastAssistant = (ctx: ExtensionContext) => {
  const branch = ctx.sessionManager.getBranch()
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i]
    if (entry.type === 'message' && entry.message.role === 'assistant') {
      return entry.message as unknown as Assistant
    }
  }
}

export default function claudeFallback(pi: ExtensionAPI) {
  const toSol = async (ctx: ExtensionContext, why: string) => {
    const sol = ctx.modelRegistry.find(FALLBACK.provider, FALLBACK.id)
    if (!sol || !(await pi.setModel(sol))) {
      ctx.ui.notify(`Claude unavailable (${why}) and ${FALLBACK.id} has no auth`, 'error')
      return false
    }
    ctx.ui.notify(`Claude unavailable (${why}): switched to ${FALLBACK.id}`, 'warning')
    return true
  }

  // Every run starts from an input: while Claude is paused, a Claude session moves to Sol before it spends a request.
  pi.on('input', async (_event, ctx) => {
    if (ctx.model?.provider !== 'anthropic') {
      return
    }
    const until = pausedUntil()
    if (Date.now() < until) {
      await toSol(ctx, `paused until ${new Date(until).toLocaleTimeString()}`)
    }
  })

  // A run that ended on a Claude access error records the pause, switches to Sol and resumes the task.
  pi.on('agent_settled', async (event, ctx) => {
    if (event.aborted) {
      return
    }
    const message = lastAssistant(ctx)
    if (message?.provider !== 'anthropic' || message.stopReason !== 'error') {
      return
    }
    const error = message.errorMessage ?? ''
    if (!ACCESS_ERROR.test(error)) {
      return
    }
    writeFileSync(STATE, JSON.stringify({ until: Date.now() + PAUSE_MS }))
    if (await toSol(ctx, 'access error')) {
      pi.sendUserMessage(`${FALLBACK_NOTICE} Continue the task from where it stopped.`)
    }
  })

  pi.registerCommand('claude-fallback', {
    description: 'Show the Claude → Sol pause, or clear it with `off`',
    handler: async (args, ctx) => {
      if (args.trim() === 'off') {
        rmSync(STATE, { force: true })
        ctx.ui.notify('Claude pause cleared', 'info')
        return
      }
      const until = pausedUntil()
      ctx.ui.notify(Date.now() < until ? `Claude paused until ${new Date(until).toLocaleString()}` : 'Claude not paused', 'info')
    }
  })
}
