import type { ExtensionAPI, ExtensionContext, ToolCallEvent } from '@earendil-works/pi-coding-agent'
import type { TestContext } from 'node:test'

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'

import rtk from '../extensions/rtk.ts'

async function loadHandler(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'pi-rtk-'))
  const binDir = join(dir, 'bin')
  const link = join(dir, 'rtk bin\'s $path;')
  const path = process.env.PATH
  const disabled = process.env.RTK_DISABLED
  t.after(() => {
    if (path === undefined) {
      delete process.env.PATH
    } else {
      process.env.PATH = path
    }
    if (disabled === undefined) {
      delete process.env.RTK_DISABLED
    } else {
      process.env.RTK_DISABLED = disabled
    }
    rmSync(dir, { force: true, recursive: true })
  })
  mkdirSync(binDir)
  writeFileSync(join(binDir, 'rtk'), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o700 })
  mkdirSync(join(binDir, 'nested'))
  symlinkSync(join(binDir, 'nested'), link)
  process.env.PATH = `${link}/..`
  delete process.env.RTK_DISABLED

  const callbacks: { tool_call?: (event: ToolCallEvent, ctx: ExtensionContext) => unknown } = {}
  const rewrites: string[][] = []
  const result = { code: 3, killed: false, stderr: '', stdout: 'rtk git status rtk --short' }
  await rtk({
    async exec(_command, args) {
      if (args[0] === '--version') {
        return { code: 0, killed: false, stderr: '', stdout: 'rtk 1.3.0' }
      }
      rewrites.push(args)
      return result
    },
    on(name: 'tool_call', handler: NonNullable<typeof callbacks.tool_call>) {
      callbacks[name] = handler
    }
  } as ExtensionAPI)
  const handler = callbacks.tool_call
  assert(handler)
  return {
    async commandAfterHook(command: string) {
      const event = { input: { command }, toolCallId: 'bash-call', toolName: 'bash', type: 'tool_call' } satisfies ToolCallEvent
      await handler(event, {} as ExtensionContext)
      return event.input.command
    },
    dir,
    result,
    rewrites
  }
}

test('Bash calls with shell syntax reach the shell untouched without requesting a rewrite', async (t) => {
  const { commandAfterHook, rewrites } = await loadHandler(t)
  for (const command of [
    'git log --oneline | tail -n 1 > oldest.txt',
    'git log --oneline | wc -l',
    'head -n 0 README.md',
    'tail -n 2 README.md',
    'head\t-n 1 README.md',
    'cd src && head -n 1 index.ts',
    'cd src && git log | head -1',
    'git log --oneline | head -n 1',
    'git log --oneline 2>&1',
    'printf "%s\\n" "rtk | tail"',
    'git status && false',
    'git status $(pwd)',
    'git status \'rtk\'',
    'git status\nfalse',
    'git status\n'
  ]) {
    assert.equal(await commandAfterHook(command), command)
  }
  assert.deepEqual(rewrites, [])
})

test('a simple rewrite runs the resolved executable and preserves an rtk argument', async (t) => {
  const { commandAfterHook, dir } = await loadHandler(t)
  const command = await commandAfterHook('git status rtk --short')
  const result = spawnSync('/bin/bash', ['-c', command], { cwd: dir, encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, 'git\nstatus\nrtk\n--short\n')
})

test('a change of directory must survive the rewrite exactly', async (t) => {
  const { commandAfterHook, result } = await loadHandler(t)
  const original = 'cd src && git status'
  assert.equal(await commandAfterHook(original), original)
  for (const prefix of ['cd src && ', ' cd . && ', 'cd . &&\t', 'cd .; ']) {
    result.stdout = `${prefix.trimStart()}rtk git status`
    const command = await commandAfterHook(`${prefix}git status`)
    assert.equal(command.slice(0, prefix.length), prefix)
    assert.match(command.slice(prefix.length), /^'.+\/rtk' git status$/)
  }
})

test('failed or killed rewrites return the original command even with partial output', async (t) => {
  const { commandAfterHook, result } = await loadHandler(t)
  const original = 'git status'
  result.code = 1
  assert.equal(await commandAfterHook(original), original)
  result.code = 0
  result.killed = true
  assert.equal(await commandAfterHook(original), original)
})
