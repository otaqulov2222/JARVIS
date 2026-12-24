import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { buildUzbekSystemPrompt } from '../bridge/language/uzbek-prompt.mjs'
import {
  CAPABILITY_NAMES,
  ScopedPermissionStore,
  TelegramAdapter,
} from '../bridge/windows/telegram-adapter.mjs'
import {
  safeCreateFolder,
  safeEditFile,
  safeMove,
  safeRename,
  safeRestoreBackup,
  safeRestoreFromRecycleBin,
  safeTrashToRecycleBin,
  safeWriteFile,
  validateUserFilePath,
} from '../bridge/windows/file-ops.mjs'

function makeTempDir(prefix = 'jarvis-234-') {
  return mkdtempSync(join(tmpdir(), prefix))
}

test('Phase 2.3.4A — Telegram permission separation, strict checks, idempotency, stale binding & prompt honesty', async () => {
  const dir = makeTempDir('jarvis-234-tg-')
  try {
    const permPath = join(dir, 'permissions.json')
    const store = new ScopedPermissionStore({ filePath: permPath, env: {} })
    store.setTelegramDirectSend(true)
    assert.equal(store.isTelegramDirectSendEnabled(), true)
    assert.equal(store.hasCapability('TELEGRAM_DIRECT_SEND'), true)
    assert.equal(store.hasCapability('SHELL_EXECUTION'), false)
    assert.equal(store.hasCapability('DEVICE_CONTROL'), false)

    // Survives reload / restart
    const reloaded = new ScopedPermissionStore({ filePath: permPath, env: {} })
    assert.equal(reloaded.isTelegramDirectSendEnabled(), true)

    let launchCalls = 0
    const fakeApps = {
      discover: async () => [{ id: 'telegram', displayName: 'Telegram', exePath: 'C:\\Users\\Test\\Telegram.exe', riskTier: 'T1' }],
      resolve: (q) => (q === 'telegram' ? { id: 'telegram', displayName: 'Telegram', exePath: 'C:\\Users\\Test\\Telegram.exe', riskTier: 'T1' } : null),
      launch: async () => {
        launchCalls++
        return { action: 'focused_existing', pid: 4444, hwnd: 99999, windowVisible: true, desktopMatchesInput: true, windowTitle: 'Telegram' }
      },
    }
    const tg = new TelegramAdapter({
      appRegistry: fakeApps,
      runner: async () => ({ ok: true, stage: 'recipient_verified', verified: false, recipientMatchedInUia: true }),
      dedupeWindowMs: 30_000,
    })

    const approval = new ApprovalEngine({ permissionStore: reloaded })
    const registry = new ToolRegistry({
      workspace: dir,
      roots: [dir],
      allowWrites: false,
      permissionStore: reloaded,
      approvalEngine: approval,
      telegramAdapter: tg,
    })

    // 1. ALLOW_WRITES=false + TELEGRAM_DIRECT_SEND=true ALLOWS scoped Telegram send
    const okSend = await registry.execute('telegram_send_message', { contact: 'Kozim aka SHERIK', message: 'salom' })
    assert.equal(okSend.ok, true)
    assert.equal(okSend.decision, 'telegram_direct_send_approved')
    assert.equal(launchCalls, 1)

    // 2. Duplicate identical send within dedupe window is BLOCKED
    const dup = await registry.execute('telegram_send_message', { contact: 'Kozim aka SHERIK', message: 'salom' })
    assert.equal(dup.ok, false)
    assert.equal(dup.data?.code ?? dup.error, 'duplicate_send_blocked')
    assert.equal(launchCalls, 1, 'Duplicate send MUST NOT relaunch or dispatch again')

    // 3. Stale PID/HWND binding is REJECTED safely
    const stale = await tg.sendMessage({
      contact: 'Ali',
      message: 'test stale',
      expectedPid: 1111,
      expectedHwnd: 99999,
    })
    assert.equal(stale.ok, false)
    assert.equal(stale.code, 'stale_window_binding')

    // 4. Ambiguous contact is REJECTED
    const amb = await registry.execute('telegram_send_message', {
      contact: 'Ali',
      message: 'salom',
      candidates: ['Ali Karimov', 'Ali Valiyev'],
    })
    assert.equal(amb.ok, false)
    assert.equal(amb.decision, 'denied_ambiguous_contact')

    // 5. Generic device/mouse/keyboard writes remain HARD BLOCKED while ALLOW_WRITES=false
    const mouse = await registry.execute('win_mouse_action', {
      action: 'left_click',
      x: 10,
      y: 10,
      targetWindowTitle: 'Sandbox',
    })
    assert.equal(mouse.ok, false)
    assert.equal(mouse.decision, 'blocked_read_only')

    // 6. Disabling TELEGRAM_DIRECT_SEND immediately blocks send (no UI -> denied)
    reloaded.setTelegramDirectSend(false)
    const blocked = await registry.execute('telegram_send_message', { contact: 'Vali', message: 'salom 2' })
    assert.equal(blocked.ok, false)
    assert.equal(blocked.decision, 'no_ui_denied')

    // 7. System prompt accurately reflects separated permissions (never lies about read-only!)
    const prompt = buildUzbekSystemPrompt({
      outputLanguage: 'uz-Latn',
      allowWrites: false,
      capabilities: {
        TELEGRAM_DIRECT_SEND: true,
        FILE_CREATE: true,
        FILE_EDIT: true,
        SHELL_EXECUTION: false,
        FILE_DELETE_PERMANENT: false,
      },
    })
    assert.match(prompt, /TELEGRAM_DIRECT_SEND/)
    assert.match(prompt, /YOQILGAN=/)
    assert.match(prompt, /BLOKLANGAN=/)
    assert.match(prompt, /hozirgi o'qish-rejimida mumkin emas/i)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Phase 2.3.4B — Full independent user file ops (create/edit/overwrite/backup/rename/move/restore) & security boundaries', async () => {
  const dir = makeTempDir('jarvis-234-files-')
  const backupDir = join(dir, '_backups')
  const backupLog = join(backupDir, 'backup-log.jsonl')
  const trashLog = join(backupDir, 'trash-log.jsonl')
  try {
    const permPath = join(dir, 'permissions.json')
    const store = new ScopedPermissionStore({ filePath: permPath, env: {} })
    store.setCapabilities({
      FILE_READ: true,
      FILE_CREATE: true,
      FILE_EDIT: true,
      FILE_OVERWRITE: true,
      FILE_RENAME: true,
      FILE_MOVE: true,
      FILE_DELETE_RECOVERABLE: true,
      FILE_DELETE_PERMANENT: false,
      WORKSPACE_EDIT: true,
      APP_CONTROL: true,
      TELEGRAM_DIRECT_SEND: true,
      SHELL_EXECUTION: false,
      DEVICE_CONTROL: false,
      ADMIN_SYSTEM_CONTROL: false,
    })
    assert.equal(CAPABILITY_NAMES.length, 14)

    // Verify persistence across reload
    const reloaded = new ScopedPermissionStore({ filePath: permPath, env: {} })
    assert.equal(reloaded.hasCapability('FILE_EDIT'), true)
    assert.equal(reloaded.hasCapability('FILE_DELETE_RECOVERABLE'), true)
    assert.equal(reloaded.hasCapability('FILE_DELETE_PERMANENT'), false)
    assert.equal(reloaded.hasCapability('SHELL_EXECUTION'), false)

    const approval = new ApprovalEngine({ permissionStore: reloaded })
    const registry = new ToolRegistry({
      workspace: dir,
      roots: [dir],
      allowWrites: false, // Global ALLOW_WRITES stays FALSE!
      permissionStore: reloaded,
      fileBackupDir: backupDir,
      fileBackupLog: backupLog,
      trashLog,
      approvalEngine: approval,
    })

    // 1. Create folder
    const mk = await registry.execute('workspace_mkdir', { path: 'docs/sub' })
    assert.equal(mk.ok, true)
    assert.equal(mk.verified, true)
    assert.equal(mk.decision, 'capability_approved')

    // 2. Create file
    const cr = await registry.execute('workspace_write_file', { path: 'docs/sub/note.txt', content: 'Salom dunyo 1' })
    assert.equal(cr.ok, true)
    assert.equal(cr.verified, true)
    assert.equal(cr.data.action, 'create_file')

    // 3. Edit file (auto-backup + atomic write + verify)
    const ed = await registry.execute('workspace_edit_file', {
      path: 'docs/sub/note.txt',
      find: 'Salom dunyo 1',
      replace: 'Yangilangan matn 2',
    })
    assert.equal(ed.ok, true)
    assert.equal(ed.verified, true)
    assert.ok(ed.data.backupPath && existsSync(ed.data.backupPath))
    assert.equal(readFileSync(join(dir, 'docs/sub/note.txt'), 'utf8'), 'Yangilangan matn 2')

    // 4. Missing find target fails honestly
    const edMiss = await registry.execute('workspace_edit_file', {
      path: 'docs/sub/note.txt',
      find: 'MAVJUD_EMAS',
      replace: 'x',
    })
    assert.equal(edMiss.ok, false)

    // 5. Overwrite creates backup & backup restores cleanly
    const ov = await registry.execute('workspace_write_file', { path: 'docs/sub/note.txt', content: 'Versiya 3' })
    assert.equal(ov.ok, true)
    assert.equal(ov.data.action, 'overwrite_file')
    assert.ok(existsSync(ov.data.backupPath))

    const rest = await registry.execute('workspace_restore_file', {
      path: 'docs/sub/note.txt',
      backupPath: ov.data.backupPath,
    })
    assert.equal(rest.ok, true)
    assert.equal(rest.verified, true)
    assert.equal(readFileSync(join(dir, 'docs/sub/note.txt'), 'utf8'), 'Yangilangan matn 2')

    // 6. Rename
    const rn = await registry.execute('workspace_rename', { path: 'docs/sub/note.txt', newName: 'renamed.txt' })
    assert.equal(rn.ok, true)
    assert.equal(rn.verified, true)
    assert.equal(existsSync(join(dir, 'docs/sub/note.txt')), false)
    assert.equal(existsSync(join(dir, 'docs/sub/renamed.txt')), true)

    // 7. Move
    const mv = await registry.execute('workspace_move', { from: 'docs/sub/renamed.txt', to: 'docs/moved.txt' })
    assert.equal(mv.ok, true)
    assert.equal(mv.verified, true)
    assert.equal(existsSync(join(dir, 'docs/moved.txt')), true)

    // 8. Security boundaries — D:, E:, UNC, system paths, secrets, broad dirs HARD BLOCKED!
    assert.equal(validateUserFilePath('D:\\secret.txt').code, 'blocked_non_c_drive')
    assert.equal(validateUserFilePath('E:\\data.txt').code, 'blocked_non_c_drive')
    assert.equal(validateUserFilePath('\\\\server\\share\\x.txt').code, 'blocked_unc_path')
    assert.equal(validateUserFilePath('C:\\Windows\\System32\\drivers\\etc\\hosts').code, 'blocked_system_path')
    assert.equal(validateUserFilePath('C:\\Program Files\\test.exe').code, 'blocked_system_path')
    assert.equal(validateUserFilePath(join(dir, '.env')).code, 'blocked_secret_file')
    assert.equal(validateUserFilePath(join(dir, 'private.pem')).code, 'blocked_secret_file')
    assert.equal(validateUserFilePath('C:\\', { blockRootDirs: true }).code, 'blocked_broad_directory')
    assert.equal(validateUserFilePath('C:\\Users', { blockRootDirs: true }).code, 'blocked_broad_directory')

    // 9. Revoking FILE_EDIT blocks edit independently while FILE_CREATE stays true
    reloaded.setCapability('FILE_EDIT', false)
    const editBlocked = await registry.execute('workspace_edit_file', {
      path: 'docs/moved.txt',
      find: 'Yangilangan',
      replace: 'Bloklangan',
    })
    assert.equal(editBlocked.ok, false)
    assert.equal(editBlocked.decision, 'blocked_read_only')

    // 10. Real direct helper sanity for permanent-path & backup logs
    assert.ok(existsSync(backupLog))
    assert.ok(readFileSync(backupLog, 'utf8').includes('overwrite'))
    assert.equal(safeCreateFolder(join(dir, 'direct-dir')).verified, true)
    assert.equal(safeWriteFile(join(dir, 'direct-dir', 'a.txt'), 'abc', { backupDir, backupLog }).verified, true)
    assert.equal(safeEditFile(join(dir, 'direct-dir', 'a.txt'), { find: 'abc', replace: 'def', backupDir, backupLog }).verified, true)
    assert.equal(safeRename(join(dir, 'direct-dir', 'a.txt'), 'b.txt').verified, true)
    assert.equal(safeMove(join(dir, 'direct-dir', 'b.txt'), join(dir, 'c.txt'), { backupDir, backupLog }).verified, true)
    assert.equal(safeRestoreBackup(ov.data.backupPath, join(dir, 'restored.txt')).verified, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Phase 2.3.4C — Live Windows Recycle Bin trash & restore on disposable C: file', async () => {
  if (process.platform !== 'win32') return
  const baseDir = join(tmpdir(), `jarvis-234-recycle-${Date.now()}`)
  mkdirSync(baseDir, { recursive: true })
  const disposable = join(baseDir, 'jarvis-disposable-recycle-test.txt')
  const trashLog = join(baseDir, 'trash-log.jsonl')
  writeFileSync(disposable, 'JARVIS recycle bin verification payload', 'utf8')
  try {
    const trashed = await safeTrashToRecycleBin(disposable, { trashLog })
    assert.equal(trashed.recycled, true)
    assert.equal(trashed.verified, true)
    assert.equal(existsSync(disposable), false, 'File should have moved to Recycle Bin')

    const restored = await safeRestoreFromRecycleBin(disposable, { trashLog })
    console.log('[RECYCLE BIN LIVE]', JSON.stringify({ trashed: trashed.verified, restored: restored.verified, error: restored.error ?? null }))
    assert.equal(restored.restored, true, `Restore failed: ${restored.error ?? 'unknown'}`)
    assert.equal(restored.verified, true)
    assert.equal(existsSync(disposable), true)
    assert.equal(readFileSync(disposable, 'utf8'), 'JARVIS recycle bin verification payload')
  } finally {
    rmSync(baseDir, { recursive: true, force: true })
  }
})
