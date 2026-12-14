import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const rulesPath = join(homedir(), 'Documents/personal/vault/principles/models/deepseek.md')

export default function modelRules(pi: ExtensionAPI) {
  pi.on('context_with_system', ({ messages }, ctx) => {
    const head = messages[0]
    if (head?.role !== 'system' || !ctx.model?.id.toLowerCase().includes('deepseek')) {
      return
    }

    try {
      const rules = readFileSync(rulesPath, 'utf8')
      const sections = { ...head.sections, model_rules: `<model_rules>\n${rules}\n</model_rules>` }
      return { messages: [{ ...head, sections }, ...messages.slice(1)] }
    } catch {
      ctx.ui.notify(`Cannot load DeepSeek rules from ${rulesPath}`, 'warning')
    }
  })
}
