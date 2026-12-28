/**
 * Safe C:-Only Document Creator & Opener (DOCX, TXT, MD, CSV).
 *
 * Security invariants:
 *   - C: drive ONLY; validates paths through `validateUserFilePath()`.
 *   - Allowed target folders: Desktop, Documents, or configured workspace.
 *   - Non-destructive by default: NEVER overwrites an existing file (auto-appends " (2)", " (3)", ...).
 *   - Pure-JS minimal OOXML `.docx` ZIP builder (Node built-in `zlib.deflateRawSync`, zero npm deps).
 *   - Verifies created file exists and has size > 0 before reporting success.
 */

import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { validateUserFilePath } from './file-ops.mjs'
import { runWindowsScript } from './native-runner.mjs'

const SUPPORTED_EXTS = new Set(['.docx', '.txt', '.md', '.csv'])

// Standard IEEE 802.3 CRC32 table for ZIP headers.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

/**
 * Minimal pure-JS ZIP archive builder (deflate) — zero external dependencies.
 */
function buildZipBuffer(entries) {
  const localParts = []
  const centralParts = []
  let offset = 0

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8')
    const rawBuf = Buffer.isBuffer(data) ? data : Buffer.from(String(data ?? ''), 'utf8')
    const compBuf = deflateRawSync(rawBuf)
    const crc = crc32(rawBuf)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0) // local file header sig
    local.writeUInt16LE(20, 4) // version needed
    local.writeUInt16LE(0, 6) // flags
    local.writeUInt16LE(8, 8) // method: deflate
    local.writeUInt16LE(0, 10) // mod time
    local.writeUInt16LE(0x5421, 12) // mod date
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compBuf.length, 18)
    local.writeUInt32LE(rawBuf.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28) // extra len
    localParts.push(local, nameBuf, compBuf)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0) // central dir header sig
    central.writeUInt16LE(20, 4) // version made by
    central.writeUInt16LE(20, 6) // version needed
    central.writeUInt16LE(0, 8) // flags
    central.writeUInt16LE(8, 10) // method: deflate
    central.writeUInt16LE(0, 12) // mod time
    central.writeUInt16LE(0x5421, 14) // mod date
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(compBuf.length, 20)
    central.writeUInt32LE(rawBuf.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30) // extra len
    central.writeUInt16LE(0, 32) // comment len
    central.writeUInt16LE(0, 34) // disk start
    central.writeUInt16LE(0, 36) // internal attrs
    central.writeUInt32LE(0, 38) // external attrs
    central.writeUInt32LE(offset, 42)
    centralParts.push(central, nameBuf)

    offset += local.length + nameBuf.length + compBuf.length
  }

  const centralBuf = Buffer.concat(centralParts)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0) // EOCD sig
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralBuf.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralBuf, end])
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** Build a valid minimal OOXML `.docx` document accepted cleanly by Microsoft Word. */
export function buildMinimalDocxBuffer(textContent = '') {
  const lines = String(textContent ?? '').replace(/\r\n/g, '\n').split('\n')
  const paragraphs = lines.map((line) => (
    line.length > 0
      ? `<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`
      : '<w:p/>'
  )).join('')

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`

  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${paragraphs}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`

  return buildZipBuffer([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'word/_rels/document.xml.rels', data: docRels },
    { name: 'word/document.xml', data: documentXml },
  ])
}

/** Local system date as YYYY-MM-DD (never UTC off-by-one!). */
export function getLocalDateStamp(date = new Date()) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function sanitizeDocBaseName(rawName, fallbackDate = getLocalDateStamp()) {
  const cleaned = String(rawName ?? '')
    .trim()
    .replace(/\.(docx|txt|md|csv)$/i, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\.+$/g, '')
    .trim()
    .slice(0, 100)
  return cleaned || fallbackDate
}

export function resolveTargetFolder(folder = 'desktop', { workspace = null, home = homedir() } = {}) {
  const key = String(folder ?? 'desktop').trim().toLowerCase()
  if (key === 'desktop' || key === 'ishchi_stol' || key === 'ishchi stol') {
    return { key: 'desktop', label: 'Desktop (ishchi stol)', dir: join(home, 'Desktop') }
  }
  if (key === 'documents' || key === 'hujjatlar') {
    return { key: 'documents', label: 'Documents (hujjatlar)', dir: join(home, 'Documents') }
  }
  if (key === 'workspace' && workspace) {
    return { key: 'workspace', label: 'Workspace', dir: resolve(workspace) }
  }
  return { key: 'desktop', label: 'Desktop (ishchi stol)', dir: join(home, 'Desktop') }
}

function pickUniquePath(dir, baseName, ext) {
  let candidate = join(dir, `${baseName}${ext}`)
  if (!existsSync(candidate)) return candidate
  for (let i = 2; i <= 50; i++) {
    candidate = join(dir, `${baseName} (${i})${ext}`)
    if (!existsSync(candidate)) return candidate
  }
  return join(dir, `${baseName} (${Date.now()})${ext}`)
}

async function defaultOpenFileOnWindows(filePath, { signal = null } = {}) {
  if (process.platform !== 'win32') {
    return { opened: false, error: 'Not running on Windows.' }
  }
  const script = `
$p = [string]$Params.path
if ([string]::IsNullOrWhiteSpace($p) -or -not (Test-Path -LiteralPath $p)) {
  throw 'file_not_found'
}
Start-Process -FilePath $p
@{ opened = $true; path = $p } | ConvertTo-Json -Compress
`
  try {
    const res = await runWindowsScript({
      script,
      input: { path: String(filePath) },
      timeoutMs: 8000,
      signal,
    })
    const ok = Boolean(res?.opened)
    return { opened: ok, ...(ok ? {} : { error: res?.error || 'Could not open file.' }) }
  } catch (err) {
    return { opened: false, error: String(err?.message ?? err).slice(0, 160) }
  }
}

/**
 * Create a brand-new non-overwriting document (.docx/.txt/.md/.csv) on C: and open it.
 */
export async function createAndOpenDocument({
  fileName = '',
  docType = 'docx',
  folder = 'desktop',
  content = '',
  openAfterCreate = true,
  workspace = null,
  home = homedir(),
  now = new Date(),
  signal = null,
  openFileFn = defaultOpenFileOnWindows,
} = {}) {
  const normExt = `.${String(docType ?? 'docx').trim().toLowerCase().replace(/^\./, '')}`
  const ext = SUPPORTED_EXTS.has(normExt)
    ? normExt
    : (SUPPORTED_EXTS.has(extname(String(fileName ?? '')).toLowerCase()) ? extname(String(fileName)).toLowerCase() : '.docx')

  const target = resolveTargetFolder(folder, { workspace, home })
  const dateStamp = getLocalDateStamp(now)
  const baseName = sanitizeDocBaseName(fileName, dateStamp)

  // Block suspicious secret names even inside Desktop/Documents.
  const probePath = join(target.dir, `${baseName}${ext}`)
  const validation = validateUserFilePath(probePath, { cwd: target.dir })
  if (!validation.ok) {
    return {
      ok: false,
      verified: false,
      state: 'failed',
      code: validation.code,
      error: validation.error,
    }
  }

  mkdirSync(target.dir, { recursive: true })
  const fullPath = pickUniquePath(target.dir, baseName, ext)
  const finalCheck = validateUserFilePath(fullPath, { cwd: target.dir })
  if (!finalCheck.ok) {
    return {
      ok: false,
      verified: false,
      state: 'failed',
      code: finalCheck.code,
      error: finalCheck.error,
    }
  }

  const buffer = ext === '.docx'
    ? buildMinimalDocxBuffer(content)
    : Buffer.from(String(content ?? ''), 'utf8')

  writeFileSync(finalCheck.resolved, buffer, { flag: 'wx' })
  const st = statSync(finalCheck.resolved)
  const createdVerified = st.isFile() && st.size === buffer.length && (ext !== '.docx' || st.size > 100)

  let opened = false
  let openError = null
  if (openAfterCreate && createdVerified) {
    const openRes = await openFileFn(finalCheck.resolved, { signal })
    opened = Boolean(openRes?.opened)
    if (!opened) openError = openRes?.error ?? null
  }

  return {
    ok: createdVerified,
    verified: createdVerified,
    state: createdVerified ? 'verified' : 'failed',
    path: finalCheck.resolved,
    fileName: basename(finalCheck.resolved),
    folder: target.key,
    folderLabel: target.label,
    docType: ext.slice(1),
    bytes: st.size,
    opened,
    ...(openError ? { openError } : {}),
  }
}
