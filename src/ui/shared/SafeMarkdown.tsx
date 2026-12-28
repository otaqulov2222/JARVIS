import type { ReactNode } from 'react'

/**
 * Pure, safe React Markdown renderer (ZERO `dangerouslySetInnerHTML`, ZERO raw HTML).
 *
 * Handles:
 *   - Headings (`#`, `##`, `###`)
 *   - Paragraphs
 *   - Bullet lists (`- `, `* `) and ordered lists (`1. `)
 *   - Blockquotes (`> `)
 *   - Fenced code blocks (```...```)
 *   - Inline **bold**, *italic*, and `code`
 *   - Full Uzbek Latin / Cyrillic Unicode & apostrophes
 *   - Optional search query `<mark class="cmsg-hl">` highlighting
 */

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function highlightQuery(text: string, query: string, keyPrefix = 'h'): ReactNode {
  const q = query.trim()
  if (!q || !text) return text
  const re = new RegExp(`(${escapeRegExp(q)})`, 'gi')
  const parts = text.split(re)
  if (parts.length <= 1) return text
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <mark key={`${keyPrefix}-${idx}`} className="cmsg-hl">
        {part}
      </mark>
    ) : (
      part
    ),
  )
}

function renderInline(line: string, query: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = []
  // Tokenize **bold**, *italic*, `code` strictly in linear left-to-right passes.
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*)/g
  let last = 0
  let m: RegExpExecArray | null
  let i = 0
  while ((m = re.exec(line)) !== null) {
    if (m.index > last) {
      out.push(highlightQuery(line.slice(last, m.index), query, `${keyPrefix}-t${i}`))
    }
    const tok = m[0]
    if (tok.startsWith('**') && tok.endsWith('**')) {
      out.push(
        <strong key={`${keyPrefix}-b${i}`}>
          {highlightQuery(tok.slice(2, -2), query, `${keyPrefix}-bt${i}`)}
        </strong>,
      )
    } else if (tok.startsWith('`') && tok.endsWith('`')) {
      out.push(
        <code key={`${keyPrefix}-c${i}`} className="cmd-inline-code">
          {highlightQuery(tok.slice(1, -1), query, `${keyPrefix}-ct${i}`)}
        </code>,
      )
    } else if (tok.startsWith('*') && tok.endsWith('*')) {
      out.push(
        <em key={`${keyPrefix}-i${i}`}>
          {highlightQuery(tok.slice(1, -1), query, `${keyPrefix}-it${i}`)}
        </em>,
      )
    }
    last = re.lastIndex
    i++
  }
  if (last < line.length) {
    out.push(highlightQuery(line.slice(last), query, `${keyPrefix}-end`))
  }
  return out
}

export function SafeMarkdown({ text, query = '' }: { text: string; query?: string }) {
  if (!text) return null
  // Defense-in-depth: never render raw leaked <tool_call> XML or raw JSON {"tool":...} markup as normal assistant prose.
  const safeText = String(text)
    .replace(
      /<\s*tool_call\b[^>]*>[\s\S]*?<\s*\/\s*tool_call\s*>/gi,
      '[Vosita chaqiruvi bajarilmadi: noto‘g‘ri matnli format bloklandi.]',
    )
    .replace(
      /\{\s*"(?:tool|tool_name|function)"\s*:\s*"[\w-]+"[\s\S]*?\}/gi,
      '[Bu amalni avtomatik bajarib bo‘lmadi.]',
    )
  const lines = safeText.replace(/\r\n/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    // Fenced code block (```lang ... ```)
    if (/^\s*```/.test(line)) {
      const codeLines: string[] = []
      i++
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++ // skip closing fence
      blocks.push(
        <pre key={`pre-${blocks.length}`} className="cmd-code-block">
          <code>{highlightQuery(codeLines.join('\n'), query, `code-${blocks.length}`)}</code>
        </pre>,
      )
      continue
    }

    // Blank line separator
    if (!line.trim()) {
      i++
      continue
    }

    // Heading (#, ##, ###)
    const hMatch = line.match(/^\s*(#{1,3})\s+(.*)$/)
    if (hMatch) {
      const level = hMatch[1].length
      const cls = `cmd-md-h cmd-md-h${level}`
      blocks.push(
        <div key={`h-${blocks.length}`} className={cls}>
          {renderInline(hMatch[2], query, `h-${blocks.length}`)}
        </div>,
      )
      i++
      continue
    }

    // Blockquote (> ...)
    if (/^\s*>\s?/.test(line)) {
      const qLines: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^\s*>\s?/, ''))
        i++
      }
      blocks.push(
        <blockquote key={`q-${blocks.length}`} className="cmd-md-quote">
          {qLines.map((ql, idx) => (
            <div key={idx}>{renderInline(ql, query, `q-${blocks.length}-${idx}`)}</div>
          ))}
        </blockquote>,
      )
      continue
    }

    // Unordered list (- ... / * ...)
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ''))
        i++
      }
      blocks.push(
        <ul key={`ul-${blocks.length}`} className="cmd-md-list">
          {items.map((it, idx) => (
            <li key={idx}>{renderInline(it, query, `ul-${blocks.length}-${idx}`)}</li>
          ))}
        </ul>,
      )
      continue
    }

    // Ordered list (1. ...), preserving start number and absorbing indented continuation lines
    // so multi-line news/report items render as 1., 2., 3. instead of resetting to 1., 1., 1.!
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const firstNum = parseInt(line.match(/^\s*(\d+)[.)]\s+/)?.[1] ?? '1', 10)
      const items: Array<{ head: string; extras: string[] }> = []
      while (i < lines.length) {
        const cur = lines[i]
        const om = cur.match(/^\s*(\d+)[.)]\s+(.*)$/)
        if (om) {
          items.push({ head: om[2], extras: [] })
          i++
          continue
        }
        // Indented continuation line belongs to the previous list item (e.g. news summary).
        if (items.length > 0 && /^ {2,}\S/.test(cur)) {
          items[items.length - 1].extras.push(cur.trim())
          i++
          continue
        }
        break
      }
      blocks.push(
        <ol
          key={`ol-${blocks.length}`}
          className="cmd-md-list"
          start={Number.isFinite(firstNum) && firstNum > 0 ? firstNum : 1}
        >
          {items.map((it, idx) => (
            <li key={idx}>
              <div>{renderInline(it.head, query, `ol-${blocks.length}-${idx}`)}</div>
              {it.extras.map((ex, eIdx) => (
                <div key={eIdx} className="cmd-md-li-sub">
                  {renderInline(ex, query, `ol-${blocks.length}-${idx}-ex${eIdx}`)}
                </div>
              ))}
            </li>
          ))}
        </ol>,
      )
      continue
    }

    // Ordinary paragraph (merge consecutive plain lines cleanly)
    const pLines: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*(```|#{1,3}\s|>\s?|[-*]\s+|\d+[.)]\s+)/.test(lines[i])
    ) {
      pLines.push(lines[i])
      i++
    }
    blocks.push(
      <p key={`p-${blocks.length}`} className="cmd-md-p">
        {pLines.map((pl, idx) => (
          <span key={idx}>
            {idx > 0 && <br />}
            {renderInline(pl, query, `p-${blocks.length}-${idx}`)}
          </span>
        ))}
      </p>,
    )
  }

  return <div className="cmd-md">{blocks}</div>
}
