import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

// Vault rules that children never see, enforced at the tool call: workflows/orchestration.md and memory/MEMORY.md.
const ALLOWED_PROVIDERS = new Set(['codex', 'pi'])
// Cursor's plan is kept for Gemini (councils), Auto and Grok 4.7 when the user names it: orchestration.md#t3-providers.
const ALLOWED_ON_CURSOR = /gemini|auto|^grok-4\.7$/i
const ASKS_FOR_PR = /\b(abr\w*|abre|open\w*|crea\w*|create\w*) (una |la |las |a |the |its |su |sus )?(draft )?(PRs?|pull requests?)\b|gh pr create/i
const ASSIGNS_PR = /--assignee @me|--add-assignee @me/
const RUNS_AGENTS = /delegate_task|\bspawn_agent\b|\bthe `?Agent`? tool\b|(?<![\w/-])sub-?(?:orquest|orchestr)(?![\w-]*\/)|lanza(r)? (tus |sus )?(propios )?agentes|launch (your own )?agents/i
const VAULT_ORCHESTRATION = 'workflows/orchestration.md'

type DelegateInput = { target?: { providerInstanceId?: string; model?: string }; task?: string }

export function delegationProblem({ target, task = '' }: DelegateInput) {
  const provider = target?.providerInstanceId
  if (provider === 'claudeAgent') {
    return 'Delegate Claude models through Pi so the shared quota pause is enforced.'
  }
  if (provider && !ALLOWED_PROVIDERS.has(provider) && !(provider === 'cursor' && ALLOWED_ON_CURSOR.test(target?.model ?? ''))) {
    return `Unsupported delegation provider "${provider}". Check workflows/orchestration.md for allowed targets.`
  }
  if (ASKS_FOR_PR.test(task) && !ASSIGNS_PR.test(task)) {
    return 'A brief that may open a PR must say to open it with `gh pr create --assignee @me` and check the assignee.'
  }
  if (RUNS_AGENTS.test(task) && !task.includes(VAULT_ORCHESTRATION)) {
    return 'A brief for a child that runs its own agents must say: "Read `~/Documents/personal/vault/workflows/orchestration.md` and follow it as the lead."'
  }
  return undefined
}

export function prCreateProblem(command: string) {
  if (/\bgh pr create\b/.test(command) && !/--assignee\b|-a\s/.test(command)) {
    return 'Open PRs assigned to Mike: add `--assignee @me` to `gh pr create`.'
  }
  return undefined
}

export default function delegationGuard(pi: ExtensionAPI) {
  pi.on('tool_call', (event) => {
    const problem = /delegate_task$/.test(event.toolName)
      ? delegationProblem(event.input as DelegateInput)
      : event.toolName === 'bash'
        ? prCreateProblem(String((event.input as { command?: string }).command ?? ''))
        : undefined
    return problem ? { block: true, reason: problem } : undefined
  })
}
