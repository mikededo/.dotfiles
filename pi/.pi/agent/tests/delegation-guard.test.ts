import assert from 'node:assert/strict'
import { test } from 'node:test'

import { delegationProblem } from '../extensions/delegation-guard.ts'

test('delegating to Claude cannot bypass the Pi quota pause', () => {
  const target = { model: 'claude-opus-5-5', providerInstanceId: 'claudeAgent' }
  assert.match(delegationProblem({ target }) ?? '', /quota pause/)
})

test('Codex and Pi targets still require complete briefs', () => {
  for (const providerInstanceId of ['codex', 'pi']) {
    const target = { providerInstanceId }
    assert.equal(delegationProblem({ target, task: 'Review the diff' }), undefined)
    assert.match(delegationProblem({ target, task: 'Open a PR' }) ?? '', /assignee/)
    for (const task of ['Use delegate_task', 'Use spawn_agent', 'Use the Agent tool', 'Use the `Agent` tool']) {
      assert.match(delegationProblem({ target, task }) ?? '', /orchestration\.md/)
      assert.equal(delegationProblem({ target, task: `Read workflows/orchestration.md. ${task}` }), undefined)
    }
  }
})

test('native delegation does not open unguarded OpenCode or arbitrary Cursor models', () => {
  for (const providerInstanceId of ['opencode', 'cursor']) {
    assert.ok(delegationProblem({ target: { model: 'deepseek', providerInstanceId } }))
  }
})

test('Cursor accepts Grok 4.7 but not other Grok versions', () => {
  assert.equal(delegationProblem({ target: { model: 'grok-4.7', providerInstanceId: 'cursor' } }), undefined)
  assert.ok(delegationProblem({ target: { model: 'grok-4.6', providerInstanceId: 'cursor' } }))
})
