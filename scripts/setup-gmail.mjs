/**
 * Interactive local Gmail setup script for JARVIS standalone Bridge.
 *
 * Usage:
 *   node .\scripts\setup-gmail.mjs           # configure / update accounts securely
 *   node .\scripts\setup-gmail.mjs --status  # check which accounts are configured (no secrets!)
 *
 * Passwords are NEVER echoed, NEVER printed, and saved outside the git repo at:
 *   C:\Users\VAKSINA\.jarvis\gmail\accounts.json
 */

import readline from 'node:readline'
import { defaultGmailService, KNOWN_OWNER_ACCOUNTS } from '../bridge/gmail/gmail-service.mjs'
import { imapListInbox } from '../bridge/gmail/gmail-client.mjs'

if (process.argv.includes('--status')) {
  console.log(JSON.stringify(defaultGmailService.getStatus(), null, 2))
  process.exit(0)
}

function ask(rl, prompt) {
  return new Promise((resolve) => rl.question(prompt, resolve))
}

function askHidden(prompt) {
  return new Promise((resolve) => {
    process.stdout.write(prompt)
    const stdin = process.stdin
    stdin.setRawMode?.(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    let buf = ''
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        stdin.setRawMode?.(false)
        stdin.pause()
        stdin.removeListener('data', onData)
        process.stdout.write('\n')
        resolve(buf)
      } else if (ch === '\u0003') {
        stdin.setRawMode?.(false)
        process.stdout.write('\nBekor qilindi.\n')
        process.exit(1)
      } else if (ch === '\u007f' || ch === '\b') {
        if (buf.length > 0) {
          buf = buf.slice(0, -1)
          process.stdout.write('\b \b')
        }
      } else {
        buf += ch
        process.stdout.write('*')
      }
    }
    stdin.on('data', onData)
  })
}

async function main() {
  console.log('\n=== JARVIS — Gmail Xavfsiz Ulanish (IMAP + SMTP TLS) ===')
  console.log('1) Har bir Google akkauntda 2-bosqichli tasdiqlashni (2-Step Verification) yoqing.')
  console.log('2) https://myaccount.google.com/apppasswords sahifasidan "JARVIS" uchun 16 belgili App Password oling.')
  console.log('3) Quyida kiriting — parol ekranda ko‘rinmaydi va faqat C:\\Users\\VAKSINA\\.jarvis\\gmail\\accounts.json ga saqlanadi.\n')

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    console.log('Tavsiya etilgan akkauntlar:')
    KNOWN_OWNER_ACCOUNTS.forEach((a, i) => console.log(`  ${i + 1}. ${a.email} (${a.alias})`))
    console.log('')

    for (const preset of KNOWN_OWNER_ACCOUNTS) {
      const answer = (await ask(rl, `${preset.email} ni hozir ulaysizmi? (ha/yoq) [ha]: `)).trim().toLowerCase()
      if (answer === 'yoq' || answer === 'n' || answer === 'no') continue
      rl.pause()
      const pw = await askHidden(`  App Password (${preset.email}): `)
      rl.resume()
      const cleanPw = pw.replace(/\s+/g, '')
      if (!cleanPw) {
        console.log('  O‘tkazib yuborildi (bo‘sh kiritildi).\n')
        continue
      }
      process.stdout.write('  Real IMAP ulanish tekshirilmoqda (read-only)... ')
      try {
        const test = await imapListInbox({ email: preset.email, appPassword: cleanPw, max: 1 })
        defaultGmailService.saveAccount({
          email: preset.email,
          alias: preset.alias,
          displayName: preset.displayName,
          appPassword: cleanPw,
        })
        console.log(`OK! (${test.unreadCount} ta o‘qilmagan xat, jami ${test.totalCount} ta)\n`)
      } catch (err) {
        console.log(`XATO: ${String(err?.message ?? err).slice(0, 120)}\n`)
      }
    }
    console.log('Yakuniy holat:')
    console.log(JSON.stringify(defaultGmailService.getStatus(), null, 2))
    console.log('\nEndi JARVIS Bridge ni qayta ishga tushiring: node .\\bridge\\server.mjs')
  } finally {
    rl.close()
  }
}

main().catch((err) => {
  console.error('Xato:', err?.message ?? err)
  process.exit(1)
})
