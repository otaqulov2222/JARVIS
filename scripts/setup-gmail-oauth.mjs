/**
 * Local Google OAuth2 (PKCE S256) setup CLI for JARVIS standalone Bridge.
 * NO 2-Step Verification / App Password required!
 *
 * Usage:
 *   node .\scripts\setup-gmail-oauth.mjs            # sign in both Gmail accounts in browser
 *   node .\scripts\setup-gmail-oauth.mjs --status   # inspect configured status (zero secrets)
 *
 * Stores credentials & tokens strictly outside the git repository:
 *   C:\Users\VAKSINA\.jarvis\gmail\credentials.json
 *   C:\Users\VAKSINA\.jarvis\gmail\tokens.json
 */

import http from 'node:http'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import readline from 'node:readline'
import {
  DEFAULT_GMAIL_CREDENTIALS_PATH,
  DEFAULT_GMAIL_DIR,
  KNOWN_OWNER_ACCOUNTS,
  defaultGmailService,
} from '../bridge/gmail/gmail-service.mjs'
import {
  buildGoogleAuthUrl,
  exchangeCodeForTokens,
  fetchUserEmail,
  generateOAuthState,
  generatePkcePair,
  oauthListInbox,
} from '../bridge/gmail/gmail-oauth.mjs'

if (process.argv.includes('--status')) {
  console.log(JSON.stringify(defaultGmailService.getStatus(), null, 2))
  process.exit(0)
}

function ask(rl, prompt) {
  return new Promise((resolve) => rl.question(prompt, resolve))
}

function openBrowser(url) {
  spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore' }).unref()
}

function signInOneAccount({ credentials, loginHint }) {
  return new Promise((resolve, reject) => {
    const pkce = generatePkcePair()
    const state = generateOAuthState()
    const server = http.createServer(async (req, res) => {
      try {
        const u = new URL(req.url || '/', 'http://127.0.0.1')
        if (u.pathname !== '/oauth2callback') {
          res.writeHead(404).end('Not found')
          return
        }
        const errParam = u.searchParams.get('error')
        if (errParam) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end('<h2>Bekor qilindi.</h2><p>Bu oynani yopishingiz mumkin.</p>')
          server.close()
          reject(new Error(`Google ruxsat bekor qilindi: ${errParam}`))
          return
        }
        const retState = u.searchParams.get('state')
        const code = u.searchParams.get('code')
        if (!code || retState !== state) {
          res.writeHead(400).end('Invalid OAuth state')
          server.close()
          reject(new Error('OAuth state mos kelmadi (xavfsizlik tekshiruvi).'))
          return
        }
        const addr = server.address()
        const redirectUri = `http://127.0.0.1:${addr.port}/oauth2callback`
        const token = await exchangeCodeForTokens({
          credentials,
          code,
          redirectUri,
          codeVerifier: pkce.verifier,
        })
        const signedInEmail = await fetchUserEmail({ accessToken: token.accessToken })
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(`<h2>JARVIS — ${signedInEmail} muvaffaqiyatli ulandi!</h2><p>Bu oynani yopib PowerShell’ga qayting.</p>`)
        server.close()
        resolve({ email: signedInEmail, token })
      } catch (err) {
        try {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end(`Xato: ${err?.message ?? err}`)
        } catch { /* ignore */ }
        server.close()
        reject(err)
      }
    })
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const redirectUri = `http://127.0.0.1:${addr.port}/oauth2callback`
      const authUrl = buildGoogleAuthUrl({
        clientId: credentials.clientId,
        redirectUri,
        state,
        codeChallenge: pkce.challenge,
        loginHint,
      })
      console.log(`  Brauzerda Google ruxsat oynasi ochilmoqda (${loginHint})...`)
      console.log('  Agar oyna avtomatik ochilmasa, shu havolani brauzerga nusxalang:')
      console.log(`  ${authUrl}\n`)
      openBrowser(authUrl)
    })
    setTimeout(() => {
      try { server.close() } catch { /* ignore */ }
      reject(new Error('Vaqt tugadi (180s).'))
    }, 180_000).unref?.()
  })
}

async function main() {
  mkdirSync(DEFAULT_GMAIL_DIR, { recursive: true })
  console.log('\n=== JARVIS — Gmail OAuth2 Ulanish (2FA SHART EMAS) ===')
  if (!existsSync(DEFAULT_GMAIL_CREDENTIALS_PATH)) {
    console.log('\nHali Google OAuth credentials.json fayli topilmadi.')
    console.log('Bir marta (5 daqiqa) bepul oling:')
    console.log('  1. https://console.cloud.google.com/ ga kiring → yangi loyiha yarating (masalan: "JARVIS").')
    console.log('  2. APIs & Services → Library → "Gmail API" ni Enable qiling.')
    console.log('  3. Google Auth Platform / OAuth consent screen → External → Test users ga ikkala Gmailingizni qo‘shing:')
    for (const a of KNOWN_OWNER_ACCOUNTS) console.log(`     - ${a.email}`)
    console.log('  4. Credentials → Create Credentials → OAuth client ID → Application type: "Desktop app" → Download JSON.')
    console.log(`  5. Yuklab olingan JSON faylni mana bu yo‘lga saqlang:\n     ${DEFAULT_GMAIL_CREDENTIALS_PATH}`)
    console.log('\nKeyin shu buyruqni qayta ishga tushiring: node .\\scripts\\setup-gmail-oauth.mjs\n')
    process.exit(1)
  }

  const credentials = defaultGmailService._loadCredentials()
  if (!credentials) {
    console.error(`XATO: ${DEFAULT_GMAIL_CREDENTIALS_PATH} faylini o‘qib bo‘lmadi yoki yaroqsiz.`)
    process.exit(1)
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    for (const preset of KNOWN_OWNER_ACCOUNTS) {
      const ans = (await ask(rl, `${preset.email} ni brauzer orqali ulaysizmi? (ha/yoq) [ha]: `)).trim().toLowerCase()
      if (ans === 'yoq' || ans === 'n' || ans === 'no') continue
      try {
        const { email, token } = await signInOneAccount({ credentials, loginHint: preset.email })
        process.stdout.write(`  Live Gmail API tekshirilmoqda (${email})... `)
        const check = await oauthListInbox({ email, credentials, token, max: 1 })
        defaultGmailService.saveOAuthToken(email, token)
        console.log(`OK! (${check.unreadCount} ta o‘qilmagan xat, jami ${check.totalCount} ta)\n`)
      } catch (err) {
        console.log(`XATO: ${String(err?.message ?? err).slice(0, 140)}\n`)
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
