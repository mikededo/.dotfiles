import { Type } from '@earendil-works/pi-ai'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import process from 'node:process'
import { Value } from 'typebox/value'

const reportSchema = Type.Object({
  schema_version: Type.Literal(1),
  thread_id: Type.String(),
  status: Type.Union([Type.Literal('reported'), Type.Literal('incomplete'), Type.Literal('not_found')]),
  workspace: Type.Union([
    Type.Null(),
    Type.Object({
      status: Type.String(),
      path: Type.Optional(Type.Union([Type.String(), Type.Null()])),
      reason: Type.String()
    })
  ]),
  processes: Type.Union([
    Type.Null(),
    Type.Array(Type.Object({
      pid: Type.Integer(),
      name: Type.String(),
      evidence: Type.Union([Type.Literal('agent_match'), Type.Literal('workspace_context')]),
      reason: Type.String()
    }))
  ]),
  hints: Type.Array(Type.String())
})

const line = (text: string) => text.replace(/\p{Cc}/gu, ' ').trim()

export default function cleanup(pi: ExtensionAPI) {
  pi.registerCommand('cleanup', {
    description: 'Report what stays for this T3 thread; never remove or settle anything',
    handler: async (args, ctx) => {
      if (!ctx.hasUI) return
      if (args.trim()) return ctx.ui.notify('Use /cleanup without arguments.', 'warning')
      const threadId = process.env.T3CODE_THREAD_ID
      if (!threadId) return ctx.ui.notify('/cleanup needs a T3 Code thread.', 'warning')

      try {
        const result = await pi.exec('lim', ['dev', 'cleanup', '--json', '--', threadId], {
          timeout: 10_000,
          maxBuffer: 256 * 1024
        })
        if (result.killed) throw new Error('lim did not finish the report within its time or output limit')
        if (result.code !== 0) throw new Error(line(result.stderr) || `lim exited with status ${result.code}`)
        const report: unknown = JSON.parse(result.stdout)
        if (!Value.Check(reportSchema, report) || report.thread_id !== threadId) {
          throw new Error('lim returned an invalid report for this thread')
        }

        const title = {
          reported: 'Cleanup report',
          incomplete: 'Incomplete cleanup report',
          not_found: 'Thread not found'
        }[report.status]
        const lines = [`${title} — nothing changed.`]
        if (report.workspace) {
          const { path, status, reason } = report.workspace
          lines.push(`Workspace: ${line(status)}${path ? ` (${line(path)})` : ''} — ${line(reason)}`)
        }
        if (report.processes?.length === 0) lines.push('No process matches in this scan.')
        for (const entry of report.processes ?? []) {
          const evidence = entry.evidence === 'agent_match' ? 'possible agent match' : 'workspace context'
          lines.push(`${entry.pid} ${line(entry.name)} (${evidence}) — ${line(entry.reason)}`)
        }
        lines.push(...report.hints.map((hint) => `Hint: ${line(hint)}`))
        ctx.ui.notify(lines.join('\n'), report.status === 'reported' ? 'info' : 'warning')
      } catch (error) {
        ctx.ui.notify(`/cleanup: ${line(error instanceof Error ? error.message : 'could not run lim')}`, 'error')
      }
    }
  })
}
