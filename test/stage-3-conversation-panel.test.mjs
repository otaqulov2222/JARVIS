import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { uiStrings } from '../src/lib/i18n.ts'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

describe('Stage 3 — Left ConversationPanel & TaskStateBadge', () => {
  const panelSrc = readFileSync(join(ROOT, 'src', 'ui', 'layout', 'ConversationPanel.tsx'), 'utf8')
  const panelCss = readFileSync(join(ROOT, 'src', 'styles', 'conversation-panel.css'), 'utf8')
  const badgeSrc = readFileSync(join(ROOT, 'src', 'ui', 'shared', 'TaskStateBadge.tsx'), 'utf8')
  const hudSrc = readFileSync(join(ROOT, 'src', 'ui', 'Hud.tsx'), 'utf8')
  const mainSrc = readFileSync(join(ROOT, 'src', 'main.tsx'), 'utf8')

  it('uses canonical store turns without slice(-4) truncation or second store', () => {
    assert.match(panelSrc, /useStore\(\(s\) => s\.turns\)/)
    assert.equal(/slice\(-4\)/.test(panelSrc), false, 'must NOT truncate to last 4 turns')
    assert.equal(/slice\(-4\)/.test(hudSrc), false, 'Hud must no longer render sliced center .log')
    assert.match(hudSrc, /<ConversationPanel/)
  })

  it('preserves rawTranscript separately and shows normalizedTranscript only when different', () => {
    assert.match(panelSrc, /const raw = item\.rawTranscript \?\? body/)
    assert.match(panelSrc, /norm\.trim\(\)\.toLowerCase\(\) !== raw\.trim\(\)\.toLowerCase\(\)/)
    assert.match(panelSrc, /t\.conversation\.userSaidLabel/)
    assert.match(panelSrc, /t\.conversation\.understoodLabel/)
    assert.match(panelSrc, /t\.conversation\.assistantReplyLabel/)
    assert.match(panelSrc, /t\.conversation\.actionLabel/)
    assert.match(panelSrc, /t\.conversation\.verificationLabel/)
  })

  it('implements safe search highlighting, match count, clear control, and smart auto-scroll', () => {
    assert.match(panelSrc, /highlightMatch/)
    assert.equal(/dangerouslySetInnerHTML/.test(panelSrc), false, 'never use unsafe HTML injection')
    assert.match(panelSrc, /t\.conversation\.matches/)
    assert.match(panelSrc, /t\.conversation\.clearSearch/)
    assert.match(panelSrc, /stickToBottomRef/)
    assert.match(panelSrc, /hasUnseenBelow/)
    assert.match(panelSrc, /t\.empty\.conversation/)
    assert.match(panelSrc, /t\.empty\.searchNoMatch/)
  })

  it('deduplicates by messageId/id and (taskId, assistant body) while keeping distinct user requests', () => {
    assert.match(panelSrc, /export function deduplicateTurns/)
    assert.match(panelSrc, /item\.messageId \?\? item\.id/)
    assert.match(panelSrc, /t\.role === 'jarvis' && t\.taskId/)
  })

  it('honestly distinguishes verified vs unverified states inside TaskStateBadge across all 3 locales', () => {
    assert.match(badgeSrc, /state === 'verified' && !verified \? 'completed' : state/)
    for (const lang of ['uz-Latn', 'uz-Cyrl', 'en']) {
      const tr = uiStrings(lang)
      for (const st of ['requested', 'accepted', 'running', 'completed', 'verified', 'failed', 'cancelled', 'timed_out']) {
        assert.ok(tr.taskStates[st])
      }
      assert.ok(tr.conversation.userSaidLabel)
      assert.ok(tr.conversation.understoodLabel)
      assert.ok(tr.conversation.assistantReplyLabel)
      assert.ok(tr.conversation.actionLabel)
      assert.ok(tr.conversation.verificationLabel)
    }
  })

  it('docks left with 380-400px reference width, responsive drawer, and imports conversation-panel.css', () => {
    assert.match(panelCss, /var\(--layout-left-w\)/)
    assert.match(panelCss, /@media\s*\(max-width:\s*1220px\)/)
    assert.match(panelCss, /\.rail-left\s*\{\s*display:\s*none;/)
    assert.match(mainSrc, /import '\.\/styles\/conversation-panel\.css'/)
  })
})
