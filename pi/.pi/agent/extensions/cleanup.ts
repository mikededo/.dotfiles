import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

import process from 'node:process'

const protocol = '2025-06-18'

type RpcResponse = {
  error?: { message?: string }
  id?: number
  result?: {
    content?: { text?: string }[]
    isError?: boolean
    structuredContent?: { sequence?: number, settlesWhenTurnEnds?: boolean }
  }
}

async function settle(endpoint: string, token: string, threadId: string) {
  const headers = new Headers({
    Accept: 'application/json, text/event-stream',
    Authorization: token.startsWith('Bearer ') ? token : `Bearer ${token}`,
    'Content-Type': 'application/json',
    'Mcp-Protocol-Version': protocol
  })
  const send = async (method: string, params: object, id?: number) => {
    const response = await fetch(endpoint, {
      body: JSON.stringify({ id, jsonrpc: '2.0', method, params }),
      headers,
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000)
    })
    const sessionId = response.headers.get('mcp-session-id')
    if (sessionId) {
      headers.set('mcp-session-id', sessionId)
    }
    const body = await response.text()
    if (!response.ok) {
      throw new Error(`T3 ${method} failed (HTTP ${response.status})`)
    }
    if (id === undefined) {
      return
    }
    const payloads = response.headers.get('content-type')?.includes('text/event-stream')
      ? body.split(/\r?\n\r?\n/).map((event) => event.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n')).filter(Boolean)
      : [body]
    const reply = payloads.map((payload) => JSON.parse(payload) as RpcResponse).find((reply) => reply.id === id)
    if (!reply?.result || reply.error) {
      throw new Error(reply?.error?.message ?? `Invalid T3 ${method} response`)
    }
    return reply.result
  }

  try {
    await send('initialize', { capabilities: {}, clientInfo: { name: 'pi-cleanup', version: '1.0.0' }, protocolVersion: protocol }, 1)
    await send('notifications/initialized', {})
    const result = await send('tools/call', { arguments: { action: 'settle', threadId }, name: 't3_thread_organize' }, 2)
    if (result?.isError) {
      throw new Error(result.content?.[0]?.text ?? 'T3 rejected settlement')
    }
    if (result?.structuredContent?.settlesWhenTurnEnds === true) {
      return 'T3 will settle this thread when the command ends, unless new work is queued.'
    }
    if (typeof result?.structuredContent?.sequence === 'number') {
      return 'Thread settled.'
    }
    throw new Error('T3 did not confirm settlement')
  } finally {
    if (headers.has('mcp-session-id')) {
      await fetch(endpoint, { headers, method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(1000) })
        .then((response) => response.body?.cancel())
        .catch(() => undefined)
    }
  }
}

export default function cleanup(pi: ExtensionAPI) {
  pi.registerCommand('cleanup', {
    description: 'Settle this T3 thread and close its terminals configured to stop on settle',
    handler: async (args, ctx) => {
      const { T3_MCP_BEARER_TOKEN: token, T3_MCP_URL: endpoint, T3CODE_THREAD_ID: threadId } = process.env
      if (!threadId || !endpoint || !token) {
        return ctx.ui.notify('/cleanup is only available in a T3 Code thread.', 'warning')
      }
      if (args.trim()) {
        return ctx.ui.notify('Use /cleanup without arguments; it only acts on this thread.', 'warning')
      }
      if (!ctx.hasUI || !ctx.isIdle()) {
        return ctx.ui.notify('Run /cleanup in an idle thread with an interactive UI.', 'warning')
      }
      const confirmed = await ctx.ui.confirm(
        'Settle this thread?',
        'T3 will close terminals configured to stop on settle and run any configured settle script. This command does not remove worktrees or stop external processes.',
        { timeout: 60_000 }
      )
      if (!confirmed) {
        return
      }
      try {
        ctx.ui.notify(await settle(endpoint, token, threadId), 'info')
      } catch (error) {
        ctx.ui.notify(`/cleanup: ${error instanceof Error ? error.message : 'T3 settlement failed'}`, 'error')
      }
    }
  })
}
