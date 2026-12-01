import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { isRestreamCwd } from './restream-guard'

// My coding rules, kept in the vault; restream has its own architecture, so they never apply there.
const RULES_FILE = join(homedir(), 'Documents/personal/vault/principles/coding-style.md')
const SECTION = 'coding_rules'

export default function codingRules(pi: ExtensionAPI) {
  pi.on('before_agent_start', (event, ctx) => {
    const sections = (event.systemPromptOptions.sections ??= {})

    // Read on every run so vault edits apply without a restart.
    try {
      if (isRestreamCwd(ctx.cwd)) {
        throw new Error('restream keeps its own rules')
      }
      sections[SECTION] = readFileSync(RULES_FILE, 'utf8')
    } catch {
      delete sections[SECTION]
    }
  })
}
