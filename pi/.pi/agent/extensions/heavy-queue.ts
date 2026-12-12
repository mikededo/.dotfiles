import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import type { ChildProcess } from 'node:child_process'

import { isToolCallEventType } from '@earendil-works/pi-coding-agent'
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

// One machine-wide slot for heavy checks: a full Finlai `quality` peaks at 19 GB
// (vault investigations/finlai/2026-12-quality-queue.md). A manual run joins the
// same queue with `lockf -k ~/.local/state/heavy-slot.lock <command>`.
export const LOCK_FILE = join(homedir(), '.local/state/heavy-slot.lock')

const FINLAI_CHECKOUT = /projects\/finlai\b/
const WAIT_NOTICE_MS = 1000

const HEAVY_COMMANDS = [
  /\bbun\s+run\b[^;&|\n]*?\s(?:quality|test(?::[\w-]+)?|build(?::[\w-]+)?|lint(?::fix)?|typecheck)(?=$|[\s;&|)])/,
  /\bturbo\s+(?:run|build|test|lint|typecheck)\b/,
  /\bvite\s+build\b/,
  /\bgit\s+commit\b(?![^;&|\n]*--no-verify)/
]

export function isHeavyCommand(command: string) {
  if (/--watch\b|\blockf\b/.test(command)) {
    return false
  }
  return HEAVY_COMMANDS.some((pattern) => pattern.test(command))
}

export function needsSlot(cwd: string, command: string) {
  return FINLAI_CHECKOUT.test(`${cwd}\n${command}`) && isHeavyCommand(command)
}

function acquireSlot(signal?: AbortSignal) {
  mkdirSync(dirname(LOCK_FILE), { recursive: true })
  const holder = spawn('/usr/bin/lockf', ['-k', LOCK_FILE, '/bin/sh', '-c', 'echo held; exec cat'], {
    stdio: ['pipe', 'pipe', 'ignore']
  })
  return new Promise<ChildProcess | undefined>((resolve) => {
    const abort = () => holder.kill()
    signal?.addEventListener('abort', abort, { once: true })
    holder.stdout.once('data', () => {
      signal?.removeEventListener('abort', abort)
      resolve(holder)
    })
    holder.once('exit', () => resolve(undefined))
  })
}

function releaseSlot(holder: ChildProcess) {
  holder.stdin?.end()
  holder.kill()
}

export default function heavyQueue(pi: ExtensionAPI) {
  const held = new Map<string, ChildProcess>()

  pi.on('tool_call', async (event, ctx) => {
    if (!isToolCallEventType('bash', event) || !needsSlot(ctx.cwd, event.input.command)) {
      return undefined
    }
    const startedAt = performance.now()
    let announcedWait = false
    const waitNotice = ctx.hasUI
      ? setTimeout(() => {
          announcedWait = true
          ctx.ui.notify('Waiting for the Finlai heavy-check slot.', 'info')
        }, WAIT_NOTICE_MS)
      : undefined
    try {
      const holder = await acquireSlot(ctx.signal)
      if (!holder) {
        return { block: true, reason: 'Aborted while waiting for the heavy-check slot.' }
      }
      held.set(event.toolCallId, holder)
      return undefined
    } finally {
      clearTimeout(waitNotice)
      if (announcedWait) {
        const seconds = ((performance.now() - startedAt) / 1000).toFixed(1)
        ctx.ui.notify(`Finlai heavy-check slot wait ended after ${seconds}s.`, 'info')
      }
    }
  })

  pi.on('tool_execution_end', (event) => {
    const holder = held.get(event.toolCallId)
    if (holder) {
      held.delete(event.toolCallId)
      releaseSlot(holder)
    }
  })

  pi.on('session_shutdown', () => {
    held.forEach(releaseSlot)
    held.clear()
  })
}
