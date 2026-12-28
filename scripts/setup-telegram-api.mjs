/**
 * Interactive local setup CLI for official Telegram MTProto API (read-only inbox + sender names).
 *
 * Usage:
 *   node .\scripts\setup-telegram-api.mjs           # sign in once locally (masked secrets!)
 *   node .\scripts\setup-telegram-api.mjs --status  # check config status (zero secrets)
 */

import { spawn } from 'node:child_process'
import { DEFAULT_TG_PYTHON, DEFAULT_TG_WORKER_PATH, runMtprotoWorker } from '../bridge/telegram/telegram-mtproto.mjs'

if (process.argv.includes('--status')) {
  runMtprotoWorker({ args: ['--status'] })
    .then((r) => console.log(JSON.stringify(r, null, 2)))
    .catch((err) => {
      console.error(JSON.stringify({ configured: false, error: err?.message ?? String(err) }, null, 2))
      process.exit(1)
    })
} else {
  const child = spawn(DEFAULT_TG_PYTHON, [DEFAULT_TG_WORKER_PATH, '--login'], {
    stdio: 'inherit',
    shell: false,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  child.on('exit', (code) => process.exit(code ?? 0))
}
