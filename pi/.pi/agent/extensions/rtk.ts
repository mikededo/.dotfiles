import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

import { isToolCallEventType } from '@earendil-works/pi-coding-agent'
import { accessSync, constants } from 'node:fs'
import { delimiter, isAbsolute } from 'node:path'
import process from 'node:process'

const REWRITE_TIMEOUT_MS = 2_000
const REWRITE_DEFER_TO_HOST = 3
const MIN_SUPPORTED_RTK_MINOR = 23
const SIMPLE_COMMAND = /^[ \t]*[\w./-]+(?:[ \t]+[\w%+,./:=@-]+)*[ \t]*$/
const CD_PREFIX = /^[ \t]*cd[ \t]+[~\w./-]+[ \t]*(?:&&|;)[ \t]*/
const HEAD_OR_TAIL = /^[ \t]*(?:[\w./-]+\/)?(?:head|tail)(?:[ \t]|$)/

function parseSemver(raw: string): [number, number, number] | null {
  const m = raw.trim().match(/(\d+)\.(\d+)\.(\d+)/)
  if (!m) {
    return null
  }
  return [Number.parseInt(m[1], 10), Number.parseInt(m[2], 10), Number.parseInt(m[3], 10)]
}

function findRtk(): null | string {
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const candidates = [
    ...dirs.map((dir) => isAbsolute(dir) ? `${dir}/rtk` : `${process.cwd()}/${dir}/rtk`),
    '/opt/homebrew/bin/rtk',
    '/usr/local/bin/rtk'
  ]
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch {
      // next candidate
    }
  }
  return null
}

async function rewriteCommand(
  pi: ExtensionAPI,
  rtkBin: string,
  cmd: string,
  signal?: AbortSignal
): Promise<null | string> {
  const result = await pi.exec(rtkBin, ['rewrite', '--', cmd], {
    signal,
    timeout: REWRITE_TIMEOUT_MS
  })
  if (result.killed || (result.code !== 0 && result.code !== REWRITE_DEFER_TO_HOST)) {
    return null
  }
  return result.stdout.trim() || null
}

export default async function (pi: ExtensionAPI) {
  const rtkBin = findRtk()
  if (!rtkBin) {
    console.warn('[rtk] rtk binary not found — extension disabled')
    return
  }

  const ver = await pi.exec(rtkBin, ['--version'], { timeout: REWRITE_TIMEOUT_MS })
  if (ver.code !== 0) {
    console.warn('[rtk] rtk --version failed — extension disabled')
    return
  }

  const parsed = parseSemver(ver.stdout.replace(/^rtk\s+/, ''))
  if (parsed) {
    const [major, minor] = parsed
    if (major === 0 && minor < MIN_SUPPORTED_RTK_MINOR) {
      console.warn(`[rtk] rtk ${ver.stdout.trim()} is too old (need >= 0.23.0) — extension disabled`)
      return
    }
  }

  const quotedRtkBin = `'${rtkBin.replaceAll('\'', '\'\\\'\'')}'`
  pi.on('tool_call', async (event, ctx) => {
    try {
      if (!isToolCallEventType('bash', event) || process.env.RTK_DISABLED === '1') {
        return
      }

      const cmd = event.input.command
      const cdPrefix = cmd.match(CD_PREFIX)?.[0] ?? ''
      const command = cmd.slice(cdPrefix.length)
      if (!SIMPLE_COMMAND.test(command) || HEAD_OR_TAIL.test(command)) {
        return
      }

      const rewritten = await rewriteCommand(pi, rtkBin, cmd, ctx.signal)
      const prefix = `${cdPrefix.trimStart()}rtk `
      if (!rewritten || rewritten === cmd || !rewritten.startsWith(prefix)) {
        return
      }
      const args = rewritten.slice(prefix.length)
      if (SIMPLE_COMMAND.test(args)) {
        event.input.command = `${cdPrefix}${quotedRtkBin} ${args}`
      }
    } catch (err) {
      console.warn('[rtk] unexpected error in tool_call handler; passing through command', err)
    }
  })
}
