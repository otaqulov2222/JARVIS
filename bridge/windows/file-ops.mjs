/**
 * Safe C:-Only User File Operations (Phase 2.3.4).
 *
 * Security invariants:
 *   - C: drive ONLY (D:, E:, UNC, and device paths hard-blocked).
 *   - Critical Windows / Program Files / ProgramData\Microsoft / Recovery / Boot
 *     / $Recycle.Bin / System Volume Information paths are HARD BLOCKED.
 *   - Credential dirs & secret files (.env*, .ssh, *.pem, *.key, etc.) HARD BLOCKED.
 *   - Overwrite / edit automatically creates a recoverable backup with SHA-256 metadata.
 *   - All writes use atomic sibling temp file + rename and read-back verification.
 *   - Deletion uses Windows Recycle Bin (recoverable) by default; broad dirs blocked.
 *   - Never claims success without verifying the actual resulting filesystem state.
 */

import { createHash, randomBytes } from 'node:crypto'
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  realpathSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { runWindowsScript } from './native-runner.mjs'

export const DEFAULT_FILE_BACKUP_DIR = join(homedir(), '.jarvis', 'file-backups')
export const DEFAULT_FILE_BACKUP_LOG = join(DEFAULT_FILE_BACKUP_DIR, 'backup-log.jsonl')
export const DEFAULT_TRASH_LOG = join(DEFAULT_FILE_BACKUP_DIR, 'trash-log.jsonl')

const SECRET_DIRS = [
  '.ssh',
  '.gnupg',
  '.aws',
  '.azure',
  '.kube',
  '.docker',
  '.claude',
  '.config/gh',
  '.config/gcloud',
]
const SECRET_FILES =
  /^(\.env(\..*)?|\.netrc|\.git-credentials|\.npmrc|\.pypirc|\.claude\.json|id_[a-z0-9]+|.*\.(pem|key|p12|pfx|kdbx))$/i

const PROTECTED_SYSTEM_PREFIXES = [
  'c:\\windows',
  'c:\\program files',
  'c:\\program files (x86)',
  'c:\\programdata\\microsoft',
  'c:\\system volume information',
  'c:\\$recycle.bin',
  'c:\\recovery',
  'c:\\boot',
  'c:\\perflogs',
]

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function resolveRealDeep(p, hops = 0) {
  let head = p
  const tail = []
  for (;;) {
    try {
      return resolve(realpathSync(head), ...tail.reverse())
    } catch {
      let isLink = false
      try {
        isLink = lstatSync(head).isSymbolicLink()
      } catch {
        // non-existent segment
      }
      if (isLink) {
        if (hops >= 40) return null
        const target = resolve(dirname(head), readlinkSync(head))
        return resolveRealDeep(resolve(target, ...tail.reverse()), hops + 1)
      }
      const up = dirname(head)
      if (up === head) return p
      tail.push(basename(head))
      head = up
    }
  }
}

function isInside(root, p) {
  const rel = relative(root, p)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function normalizeWinPath(p) {
  return String(p ?? '').replace(/\//g, '\\').toLowerCase()
}

/**
 * Validate a path for user-owned file operations on C: drive.
 * Returns `{ ok: true, resolved }` or `{ ok: false, code, error }`.
 */
export function validateUserFilePath(targetPath, { cwd = process.cwd(), blockRootDirs = false } = {}) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) {
    return { ok: false, code: 'invalid_path', error: 'Yaroqli fayl yoki papka yo‘li ko‘rsatilmagan.' }
  }
  const raw = targetPath.trim()
  if (/^\\\\/.test(raw)) {
    return { ok: false, code: 'blocked_unc_path', error: 'UNC va qurilma yo‘llariga ruxsat berilmagan.' }
  }
  if (/^[a-zA-Z]:/.test(raw) && !/^c:/i.test(raw)) {
    return {
      ok: false,
      code: 'blocked_non_c_drive',
      error: `Xavfsizlik siyosati bo‘yicha faqat C: diskka ruxsat berilgan ("${raw.slice(0, 2)}" bloklandi).`,
    }
  }

  const expanded = raw.startsWith('~') ? join(homedir(), raw.slice(1)) : raw
  const resolved = resolveRealDeep(resolve(cwd, expanded))
  if (!resolved) {
    return { ok: false, code: 'unresolvable_path', error: 'Fayl yo‘lini aniqlab bo‘lmadi (symlink xatosi).' }
  }
  if (process.platform === 'win32' && !/^c:\\/i.test(resolved)) {
    return {
      ok: false,
      code: 'blocked_non_c_drive',
      error: 'Xavfsizlik siyosati bo‘yicha faqat C: diskdagi fayllarga ruxsat berilgan.',
    }
  }

  const lower = normalizeWinPath(resolved)
  for (const sys of PROTECTED_SYSTEM_PREFIXES) {
    if (lower === sys || lower.startsWith(`${sys}\\`)) {
      return {
        ok: false,
        code: 'blocked_system_path',
        error: `Tizim yoki o‘rnatilgan dastur papkasi himoyalangan: "${resolved}".`,
      }
    }
  }

  // Secret credential dirs inside home directory
  const homeReal = resolveRealDeep(homedir())
  if (homeReal && isInside(homeReal, resolved)) {
    const rel = relative(homeReal, resolved).replace(/\\/g, '/').toLowerCase()
    if (SECRET_DIRS.some((d) => rel === d || rel.startsWith(`${d}/`))) {
      return {
        ok: false,
        code: 'blocked_secret_path',
        error: `Maxfiy kalit/kredensial papkasiga kirish bloklangan: "${basename(resolved)}".`,
      }
    }
  }

  if (SECRET_FILES.test(basename(resolved))) {
    return {
      ok: false,
      code: 'blocked_secret_file',
      error: `Maxfiy faylga kirish bloklangan: "${basename(resolved)}".`,
    }
  }

  if (blockRootDirs) {
    const trimmedLower = lower.replace(/\\+$/, '')
    const homeLower = homeReal ? normalizeWinPath(homeReal).replace(/\\+$/, '') : ''
    const broadDirs = new Set([
      'c:',
      'c:\\users',
      homeLower,
      homeLower ? `${homeLower}\\desktop` : '',
      homeLower ? `${homeLower}\\documents` : '',
      homeLower ? `${homeLower}\\downloads` : '',
      homeLower ? `${homeLower}\\pictures` : '',
      homeLower ? `${homeLower}\\videos` : '',
      homeLower ? `${homeLower}\\music` : '',
      homeLower ? `${homeLower}\\.jarvis` : '',
    ])
    if (broadDirs.has(trimmedLower)) {
      return {
        ok: false,
        code: 'blocked_broad_directory',
        error: `Keng foydalanuvchi papkasini to‘g‘ridan-to‘g‘ri o‘chirish bloklangan: "${resolved}".`,
      }
    }
  }

  return { ok: true, resolved }
}

function appendJsonl(logPath, entry) {
  try {
    mkdirSync(dirname(logPath), { recursive: true })
    appendFileSync(logPath, `${JSON.stringify({ ...entry, at: new Date().toISOString() })}\n`, 'utf8')
  } catch {
    // non-fatal for operation result; reported if needed
  }
}

function createBackupIfExists(filePath, { backupDir = DEFAULT_FILE_BACKUP_DIR, backupLog = DEFAULT_FILE_BACKUP_LOG, action = 'overwrite' } = {}) {
  if (!existsSync(filePath)) return null
  const st = statSync(filePath)
  if (!st.isFile()) return null
  mkdirSync(backupDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const safeBase = basename(filePath).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80)
  const backupPath = join(backupDir, `${stamp}_${randomBytes(3).toString('hex')}_${safeBase}`)
  copyFileSync(filePath, backupPath)
  const buf = readFileSync(backupPath)
  const sha256 = sha256Hex(buf)
  appendJsonl(backupLog, { action, originalPath: filePath, backupPath, size: buf.length, sha256 })
  return { backupPath, size: buf.length, sha256 }
}

function atomicWriteVerified(filePath, buffer) {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.jarvis-tmp-${process.pid}-${randomBytes(4).toString('hex')}`
  writeFileSync(tmpPath, buffer)
  try {
    renameSync(tmpPath, filePath)
  } catch (err) {
    try { unlinkSync(tmpPath) } catch {}
    throw err
  }
  const verifyBuf = readFileSync(filePath)
  const expectedHash = sha256Hex(buffer)
  const actualHash = sha256Hex(verifyBuf)
  const verified = verifyBuf.length === buffer.length && expectedHash === actualHash
  return { verified, bytes: verifyBuf.length, sha256: actualHash }
}

export function safeCreateFolder(dirPath, { cwd = process.cwd() } = {}) {
  const check = validateUserFilePath(dirPath, { cwd })
  if (!check.ok) throw Object.assign(new Error(check.error), { code: check.code })
  mkdirSync(check.resolved, { recursive: true })
  const st = statSync(check.resolved)
  const verified = st.isDirectory()
  return {
    action: 'create_folder',
    path: check.resolved,
    verified,
    state: verified ? 'verified' : 'completed',
  }
}

export function safeWriteFile(
  filePath,
  content,
  {
    cwd = process.cwd(),
    backupDir = DEFAULT_FILE_BACKUP_DIR,
    backupLog = DEFAULT_FILE_BACKUP_LOG,
    overwrite = true,
    maxBytes = 2 * 1024 * 1024,
  } = {},
) {
  const check = validateUserFilePath(filePath, { cwd })
  if (!check.ok) throw Object.assign(new Error(check.error), { code: check.code })
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content ?? ''), 'utf8')
  if (buf.length > maxBytes) {
    throw Object.assign(new Error(`Fayl hajmi ${maxBytes} bayt limitidan oshib ketdi.`), { code: 'file_too_large' })
  }
  const existed = existsSync(check.resolved)
  if (existed && !overwrite) {
    throw Object.assign(new Error(`Fayl allaqachon mavjud: "${check.resolved}".`), { code: 'file_exists' })
  }
  const backup = existed ? createBackupIfExists(check.resolved, { backupDir, backupLog, action: 'overwrite' }) : null
  const written = atomicWriteVerified(check.resolved, buf)
  return {
    action: existed ? 'overwrite_file' : 'create_file',
    path: check.resolved,
    bytes: written.bytes,
    sha256: written.sha256,
    existedBefore: existed,
    ...(backup ? { backupPath: backup.backupPath } : {}),
    verified: written.verified,
    state: written.verified ? 'verified' : 'completed',
  }
}

export function safeEditFile(
  filePath,
  {
    find,
    replace,
    replaceAll = false,
    cwd = process.cwd(),
    backupDir = DEFAULT_FILE_BACKUP_DIR,
    backupLog = DEFAULT_FILE_BACKUP_LOG,
  } = {},
) {
  const check = validateUserFilePath(filePath, { cwd })
  if (!check.ok) throw Object.assign(new Error(check.error), { code: check.code })
  if (!existsSync(check.resolved)) {
    throw Object.assign(new Error(`Tahrirlanadigan fayl topilmadi: "${check.resolved}".`), { code: 'not_found' })
  }
  const st = statSync(check.resolved)
  if (!st.isFile()) {
    throw Object.assign(new Error('Ko‘rsatilgan manzil oddiy fayl emas.'), { code: 'not_a_file' })
  }
  if (typeof find !== 'string' || find.length === 0) {
    throw Object.assign(new Error('Almashtiriladigan matn (find) bo‘sh bo‘lmasligi kerak.'), { code: 'invalid_find' })
  }
  const origText = readFileSync(check.resolved, 'utf8')
  if (!origText.includes(find)) {
    throw Object.assign(new Error('Belgilangan matn fayl ichida topilmadi — tahrirlash bajarilmadi.'), { code: 'target_not_found' })
  }
  const nextText = replaceAll
    ? origText.split(find).join(String(replace ?? ''))
    : origText.replace(find, () => String(replace ?? ''))
  const backup = createBackupIfExists(check.resolved, { backupDir, backupLog, action: 'edit' })
  const written = atomicWriteVerified(check.resolved, Buffer.from(nextText, 'utf8'))
  const containsReplacement = !replace || readFileSync(check.resolved, 'utf8').includes(String(replace))
  const verified = written.verified && containsReplacement
  return {
    action: 'edit_file',
    path: check.resolved,
    bytes: written.bytes,
    sha256: written.sha256,
    backupPath: backup?.backupPath ?? null,
    verified,
    state: verified ? 'verified' : 'completed',
  }
}

export function safeRename(oldPath, newName, { cwd = process.cwd() } = {}) {
  const check = validateUserFilePath(oldPath, { cwd, blockRootDirs: true })
  if (!check.ok) throw Object.assign(new Error(check.error), { code: check.code })
  if (!existsSync(check.resolved)) {
    throw Object.assign(new Error(`Fayl yoki papka topilmadi: "${check.resolved}".`), { code: 'not_found' })
  }
  const cleanName = String(newName ?? '').trim()
  if (!cleanName || /[\\/:*?"<>|]/.test(cleanName)) {
    throw Object.assign(new Error('Yangi nom yaroqsiz.'), { code: 'invalid_name' })
  }
  const destPath = join(dirname(check.resolved), cleanName)
  const destCheck = validateUserFilePath(destPath, { cwd })
  if (!destCheck.ok) throw Object.assign(new Error(destCheck.error), { code: destCheck.code })
  if (existsSync(destCheck.resolved)) {
    throw Object.assign(new Error(`Bu nomdagi fayl/papka allaqachon mavjud: "${destCheck.resolved}".`), { code: 'target_exists' })
  }
  renameSync(check.resolved, destCheck.resolved)
  const verified = !existsSync(check.resolved) && existsSync(destCheck.resolved)
  return {
    action: 'rename',
    from: check.resolved,
    to: destCheck.resolved,
    verified,
    state: verified ? 'verified' : 'completed',
  }
}

export function safeMove(srcPath, destPath, { cwd = process.cwd(), backupDir = DEFAULT_FILE_BACKUP_DIR, backupLog = DEFAULT_FILE_BACKUP_LOG } = {}) {
  const srcCheck = validateUserFilePath(srcPath, { cwd, blockRootDirs: true })
  if (!srcCheck.ok) throw Object.assign(new Error(srcCheck.error), { code: srcCheck.code })
  const destCheck = validateUserFilePath(destPath, { cwd })
  if (!destCheck.ok) throw Object.assign(new Error(destCheck.error), { code: destCheck.code })
  if (!existsSync(srcCheck.resolved)) {
    throw Object.assign(new Error(`Manba fayl/papka topilmadi: "${srcCheck.resolved}".`), { code: 'not_found' })
  }
  const srcStat = statSync(srcCheck.resolved)
  let targetFinal = destCheck.resolved
  if (existsSync(targetFinal) && statSync(targetFinal).isDirectory()) {
    targetFinal = join(targetFinal, basename(srcCheck.resolved))
  }
  const finalCheck = validateUserFilePath(targetFinal, { cwd })
  if (!finalCheck.ok) throw Object.assign(new Error(finalCheck.error), { code: finalCheck.code })
  const backup = existsSync(finalCheck.resolved) && statSync(finalCheck.resolved).isFile()
    ? createBackupIfExists(finalCheck.resolved, { backupDir, backupLog, action: 'move_overwrite' })
    : null
  mkdirSync(dirname(finalCheck.resolved), { recursive: true })
  const origHash = srcStat.isFile() ? sha256Hex(readFileSync(srcCheck.resolved)) : null
  try {
    renameSync(srcCheck.resolved, finalCheck.resolved)
  } catch {
    if (!srcStat.isFile()) throw new Error('Papkani ko‘chirib bo‘lmadi.')
    copyFileSync(srcCheck.resolved, finalCheck.resolved)
    const copiedHash = sha256Hex(readFileSync(finalCheck.resolved))
    if (copiedHash !== origHash) throw new Error('Ko‘chirishda hash mos kelmadi.')
    unlinkSync(srcCheck.resolved)
  }
  const movedHash = srcStat.isFile() && existsSync(finalCheck.resolved)
    ? sha256Hex(readFileSync(finalCheck.resolved))
    : null
  const verified = !existsSync(srcCheck.resolved) && existsSync(finalCheck.resolved) && (!origHash || origHash === movedHash)
  return {
    action: 'move',
    from: srcCheck.resolved,
    to: finalCheck.resolved,
    ...(backup ? { backupPath: backup.backupPath } : {}),
    verified,
    state: verified ? 'verified' : 'completed',
  }
}

/**
 * Send a file or folder on C: to the Windows Recycle Bin (recoverable!).
 * NEVER performs permanent delete.
 */
export async function safeTrashToRecycleBin(
  targetPath,
  { cwd = process.cwd(), trashLog = DEFAULT_TRASH_LOG, runner = runWindowsScript, signal } = {},
) {
  const check = validateUserFilePath(targetPath, { cwd, blockRootDirs: true })
  if (!check.ok) throw Object.assign(new Error(check.error), { code: check.code })
  if (!existsSync(check.resolved)) {
    throw Object.assign(new Error(`O‘chiriladigan fayl/papka topilmadi: "${check.resolved}".`), { code: 'not_found' })
  }
  const st = statSync(check.resolved)
  const isDir = st.isDirectory()
  const res = await runner({
    input: { targetPath: check.resolved, isDir },
    signal,
    timeoutMs: 12_000,
    script: `
      Add-Type -AssemblyName Microsoft.VisualBasic
      $p = [string]$Params.targetPath
      $isDir = [bool]$Params.isDir
      if ($isDir) {
        [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory(
          $p,
          [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,
          [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin
        )
      } else {
        [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile(
          $p,
          [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,
          [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin
        )
      }
      @{ ok = (-not (Test-Path -LiteralPath $p)); path = $p; recycled = $true } | ConvertTo-Json -Compress
    `,
  })
  const verified = Boolean(res?.ok && !existsSync(check.resolved))
  appendJsonl(trashLog, {
    action: 'recycle_bin_trash',
    path: check.resolved,
    isDir,
    size: isDir ? null : st.size,
    verified,
  })
  return {
    action: 'trash_to_recycle_bin',
    path: check.resolved,
    isDir,
    recycled: verified,
    recoverable: true,
    verified,
    state: verified ? 'verified' : 'failed',
  }
}

/**
 * Restore an exact item from Windows Recycle Bin by original path using Shell.Application.
 */
export async function safeRestoreFromRecycleBin(
  originalPath,
  { cwd = process.cwd(), trashLog = DEFAULT_TRASH_LOG, runner = runWindowsScript, signal } = {},
) {
  const check = validateUserFilePath(originalPath, { cwd, blockRootDirs: true })
  if (!check.ok) throw Object.assign(new Error(check.error), { code: check.code })
  const targetDir = dirname(check.resolved)
  const targetName = basename(check.resolved)
  const dotIdx = targetName.lastIndexOf('.')
  const targetBaseName = dotIdx > 0 ? targetName.slice(0, dotIdx) : targetName
  const res = await runner({
    input: { targetDir, targetName, targetBaseName, fullPath: check.resolved },
    signal,
    timeoutMs: 12_000,
    script: `
      $shell = New-Object -ComObject Shell.Application
      $bin = $shell.Namespace(10)
      $wantDir = ([string]$Params.targetDir).TrimEnd('\\').ToLower()
      $wantName = ([string]$Params.targetName).ToLower()
      $wantBase = ([string]$Params.targetBaseName).ToLower()
      $found = $null
      foreach ($item in $bin.Items()) {
        $origLoc = ([string]$bin.GetDetailsOf($item, 1)).TrimEnd('\\').ToLower()
        $origName = ([string]$item.Name).ToLower()
        if ($origLoc -eq $wantDir -and ($origName -eq $wantName -or $origName -eq $wantBase)) {
          $found = $item
        }
      }
      if (-not $found) {
        @{ ok = $false; code = 'not_in_recycle_bin'; error = 'Fayl Savatchada (Recycle Bin) topilmadi.' } | ConvertTo-Json -Compress
        exit 0
      }
      $restored = $false
      foreach ($v in $found.Verbs()) {
        $vn = ([string]$v.Name).Replace('&', '').ToLower()
        if ($vn -match 'restore|восстановить|tiklash') {
          $v.DoIt()
          $restored = $true
          break
        }
      }
      Start-Sleep -Milliseconds 300
      $exists = Test-Path -LiteralPath ([string]$Params.fullPath)
      @{ ok = ($restored -and $exists); restored = $restored; exists = $exists; path = [string]$Params.fullPath } | ConvertTo-Json -Compress
    `,
  })
  const verified = Boolean(res?.ok && existsSync(check.resolved))
  appendJsonl(trashLog, { action: 'recycle_bin_restore', path: check.resolved, verified })
  return {
    action: 'restore_from_recycle_bin',
    path: check.resolved,
    restored: verified,
    verified,
    state: verified ? 'verified' : 'failed',
    ...(res?.error ? { error: res.error } : {}),
  }
}

export function safeRestoreBackup(backupPath, targetPath, { cwd = process.cwd() } = {}) {
  const bCheck = validateUserFilePath(backupPath, { cwd })
  if (!bCheck.ok) throw Object.assign(new Error(bCheck.error), { code: bCheck.code })
  const tCheck = validateUserFilePath(targetPath, { cwd })
  if (!tCheck.ok) throw Object.assign(new Error(tCheck.error), { code: tCheck.code })
  if (!existsSync(bCheck.resolved)) {
    throw Object.assign(new Error(`Zaxira nusxa topilmadi: "${bCheck.resolved}".`), { code: 'backup_not_found' })
  }
  const buf = readFileSync(bCheck.resolved)
  const written = atomicWriteVerified(tCheck.resolved, buf)
  return {
    action: 'restore_backup',
    backupPath: bCheck.resolved,
    path: tCheck.resolved,
    bytes: written.bytes,
    sha256: written.sha256,
    verified: written.verified,
    state: written.verified ? 'verified' : 'completed',
  }
}
