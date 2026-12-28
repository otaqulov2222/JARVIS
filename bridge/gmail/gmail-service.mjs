/**
 * Local multi-account Gmail service for standalone JARVIS Bridge.
 *
 * Supports BOTH:
 *   1. Official Google OAuth2 Desktop API (NO 2-Step Verification required!)
 *      Credentials: C:\Users\VAKSINA\.jarvis\gmail\credentials.json
 *      Tokens:      C:\Users\VAKSINA\.jarvis\gmail\tokens.json
 *   2. Optional IMAP + SMTP TLS with Google App Password
 *      Accounts:    C:\Users\VAKSINA\.jarvis\gmail\accounts.json
 *
 * Never logs, prints, or returns passwords, client secrets, or tokens.
 * Never fabricates emails when an account is not configured.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { imapGetMessage, imapListInbox, smtpSendEmail } from './gmail-client.mjs'
import {
  oauthGetMessage,
  oauthListInbox,
  oauthMarkRead,
  oauthSendEmail,
  parseGoogleCredentialsJson,
} from './gmail-oauth.mjs'
import { buildGmailReportUz, isValidEmailAddress } from './gmail-codec.mjs'

export const DEFAULT_GMAIL_DIR = join(homedir(), '.jarvis', 'gmail')
export const DEFAULT_GMAIL_CONFIG_PATH = join(DEFAULT_GMAIL_DIR, 'accounts.json')
export const DEFAULT_GMAIL_CREDENTIALS_PATH = join(DEFAULT_GMAIL_DIR, 'credentials.json')
export const DEFAULT_GMAIL_TOKENS_PATH = join(DEFAULT_GMAIL_DIR, 'tokens.json')

export const KNOWN_OWNER_ACCOUNTS = Object.freeze([
  Object.freeze({ email: 'otaqulov2222@gmail.com', alias: 'ish', displayName: 'Firdavs' }),
  Object.freeze({ email: 'saydirasulovfirdavs040507@gmail.com', alias: 'shaxsiy', displayName: 'Firdavs' }),
])

export function resolveAccountQuery(query, accounts = KNOWN_OWNER_ACCOUNTS) {
  const q = String(query ?? '').toLowerCase().trim()
  if (!q || /(ikkala|barcha|hamma|both|all)/i.test(q)) return null // means all accounts
  const exact = accounts.find((a) => a.email.toLowerCase() === q)
  if (exact) return exact.email
  if (/(otaqulov|ish\b|loyiha|work|asosiy|main|default)/i.test(q)) {
    return accounts.find((a) => a.email.toLowerCase().includes('otaqulov'))?.email ?? accounts[0]?.email ?? null
  }
  if (/(firdavs|saydirasulov|shaxsiy|personal|ikkinchi|second)/i.test(q)) {
    return accounts.find((a) => a.email.toLowerCase().includes('saydirasulov'))?.email ?? accounts[1]?.email ?? null
  }
  return accounts.find((a) => a.email.toLowerCase().includes(q))?.email ?? null
}

export class GmailService {
  constructor({
    configPath = DEFAULT_GMAIL_CONFIG_PATH,
    credentialsPath = DEFAULT_GMAIL_CREDENTIALS_PATH,
    tokensPath = DEFAULT_GMAIL_TOKENS_PATH,
    listFn = imapListInbox,
    getFn = imapGetMessage,
    sendFn = smtpSendEmail,
    oauthListFn = oauthListInbox,
    oauthGetFn = oauthGetMessage,
    oauthSendFn = oauthSendEmail,
    oauthMarkReadFn = oauthMarkRead,
  } = {}) {
    this.configPath = configPath
    this.credentialsPath = credentialsPath
    this.tokensPath = tokensPath
    this.listFn = listFn
    this.getFn = getFn
    this.sendFn = sendFn
    this.oauthListFn = oauthListFn
    this.oauthGetFn = oauthGetFn
    this.oauthSendFn = oauthSendFn
    this.oauthMarkReadFn = oauthMarkReadFn
  }

  _loadCredentials() {
    try {
      if (!existsSync(this.credentialsPath)) return null
      return parseGoogleCredentialsJson(readFileSync(this.credentialsPath, 'utf8'))
    } catch {
      return null
    }
  }

  _loadTokens() {
    try {
      if (!existsSync(this.tokensPath)) return {}
      const parsed = JSON.parse(readFileSync(this.tokensPath, 'utf8'))
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }

  saveOAuthToken(email, token) {
    const cleanEmail = String(email ?? '').trim().toLowerCase()
    if (!isValidEmailAddress(cleanEmail)) throw new Error('Email manzili yaroqsiz.')
    if (!token?.accessToken && !token?.refreshToken) throw new Error('OAuth token yaroqsiz.')
    const all = this._loadTokens()
    all[cleanEmail] = {
      accessToken: token.accessToken,
      refreshToken: token.refreshToken ?? all[cleanEmail]?.refreshToken ?? null,
      expiresAt: Number(token.expiresAt) || 0,
      scope: token.scope || '',
      updatedAt: new Date().toISOString(),
    }
    mkdirSync(dirname(this.tokensPath), { recursive: true })
    writeFileSync(this.tokensPath, JSON.stringify(all, null, 2), { encoding: 'utf8', mode: 0o600 })
    return { email: cleanEmail, saved: true }
  }

  _loadAccounts() {
    try {
      if (!existsSync(this.configPath)) return []
      const parsed = JSON.parse(readFileSync(this.configPath, 'utf8'))
      const arr = Array.isArray(parsed?.accounts) ? parsed.accounts : []
      return arr
        .filter((a) => isValidEmailAddress(a?.email) && typeof a?.appPassword === 'string' && a.appPassword.replace(/\s+/g, '').length >= 8)
        .map((a) => ({
          email: String(a.email).trim().toLowerCase(),
          alias: String(a.alias || '').trim(),
          displayName: String(a.displayName || 'Firdavs').trim(),
          appPassword: String(a.appPassword).replace(/\s+/g, ''),
        }))
    } catch {
      return []
    }
  }

  _getEffectiveAccounts() {
    const map = new Map()
    const creds = this._loadCredentials()
    const tokens = this._loadTokens()
    if (creds) {
      for (const [email, token] of Object.entries(tokens)) {
        if (!isValidEmailAddress(email) || (!token?.accessToken && !token?.refreshToken)) continue
        const preset = KNOWN_OWNER_ACCOUNTS.find((k) => k.email === email)
        map.set(email, {
          email,
          alias: preset?.alias || (email.includes('otaqulov') ? 'ish' : 'shaxsiy'),
          displayName: preset?.displayName || 'Firdavs',
          authMode: 'oauth2',
          credentials: creds,
          token,
        })
      }
    }
    for (const a of this._loadAccounts()) {
      if (!map.has(a.email)) {
        map.set(a.email, { ...a, authMode: 'app_password' })
      }
    }
    return [...map.values()]
  }

  saveAccount({ email, alias = '', displayName = 'Firdavs', appPassword }) {
    const cleanEmail = String(email ?? '').trim().toLowerCase()
    const cleanPw = String(appPassword ?? '').replace(/\s+/g, '')
    if (!isValidEmailAddress(cleanEmail)) throw new Error('Email manzili yaroqsiz.')
    if (cleanPw.length < 8) throw new Error('Google App Password kamida 8 ta belgi bo‘lishi kerak (odatda 16 ta).')
    const existing = this._loadAccounts().filter((a) => a.email !== cleanEmail)
    existing.push({ email: cleanEmail, alias: alias || (cleanEmail.includes('otaqulov') ? 'ish' : 'shaxsiy'), displayName, appPassword: cleanPw })
    mkdirSync(dirname(this.configPath), { recursive: true })
    writeFileSync(this.configPath, JSON.stringify({ accounts: existing }, null, 2), { encoding: 'utf8', mode: 0o600 })
    return { email: cleanEmail, saved: true, totalConfigured: existing.length }
  }

  getStatus() {
    const effective = this._getEffectiveAccounts()
    return {
      configuredCount: effective.length,
      hasOAuthCredentials: Boolean(this._loadCredentials()),
      credentialsPath: this.credentialsPath,
      tokensPath: this.tokensPath,
      configPath: this.configPath,
      accounts: effective.map((a) => ({ email: a.email, alias: a.alias, authMode: a.authMode, configured: true })),
      missing: KNOWN_OWNER_ACCOUNTS
        .filter((k) => !effective.some((c) => c.email === k.email))
        .map((k) => k.email),
    }
  }

  _notConfiguredResponse() {
    return {
      ok: false,
      verified: false,
      state: 'not_configured',
      code: 'gmail_not_configured',
      error: 'Lokal JARVIS Gmail ulanishi hali sozlanmagan. 2FA yoqmasdan ulash uchun PowerShell’da "node .\\scripts\\setup-gmail-oauth.mjs" buyrug‘ini ishga tushiring.',
    }
  }

  async readInbox({ account = null, unreadOnly = false, max = 10, signal } = {}) {
    const configured = this._getEffectiveAccounts()
    if (configured.length === 0) return this._notConfiguredResponse()

    const resolvedEmail = resolveAccountQuery(account, configured)
    const targets = resolvedEmail ? configured.filter((a) => a.email === resolvedEmail) : configured
    if (targets.length === 0) {
      return {
        ok: false,
        verified: false,
        state: 'failed',
        code: 'account_not_configured',
        error: `"${account}" akkaunti lokal JARVIS Gmail sozlamalarida topilmadi.`,
      }
    }

    const results = await Promise.all(
      targets.map(async (acc) => {
        try {
          if (acc.authMode === 'oauth2') {
            return await this.oauthListFn({
              email: acc.email,
              credentials: acc.credentials,
              token: acc.token,
              onTokenUpdated: (em, t) => this.saveOAuthToken(em, t),
              max,
              unreadOnly,
              signal,
            })
          }
          return await this.listFn({
            email: acc.email,
            appPassword: acc.appPassword,
            max,
            unreadOnly,
            signal,
          })
        } catch (err) {
          return {
            ok: false,
            verified: false,
            email: acc.email,
            error: String(err?.message ?? err).includes('Invalid credentials')
              ? 'App Password noto‘g‘ri yoki muddati tugagan.'
              : String(err?.message ?? err).slice(0, 140),
          }
        }
      }),
    )

    const anyOk = results.some((r) => r.ok)
    const report = buildGmailReportUz(results)
    return {
      ok: anyOk,
      verified: results.every((r) => r.ok && r.verified),
      state: anyOk ? 'verified' : 'failed',
      accounts: results,
      reportText: report.text,
      spokenText: report.spokenText,
      fetchedAt: new Date().toISOString(),
    }
  }

  async readMessage({ account = null, uid, signal } = {}) {
    const configured = this._getEffectiveAccounts()
    if (configured.length === 0) return this._notConfiguredResponse()
    const resolvedEmail = resolveAccountQuery(account, configured) || configured[0].email
    const target = configured.find((a) => a.email === resolvedEmail)
    if (!target) {
      return { ok: false, verified: false, state: 'failed', error: 'Ko‘rsatilgan Gmail akkaunti topilmadi.' }
    }
    try {
      if (target.authMode === 'oauth2') {
        return await this.oauthGetFn({
          email: target.email,
          credentials: target.credentials,
          token: target.token,
          onTokenUpdated: (em, t) => this.saveOAuthToken(em, t),
          uid,
          signal,
        })
      }
      return await this.getFn({ email: target.email, appPassword: target.appPassword, uid, signal })
    } catch (err) {
      return { ok: false, verified: false, state: 'failed', error: String(err?.message ?? err).slice(0, 160) }
    }
  }

  async sendEmail({ fromAccount = null, to, subject, body, inReplyTo = null, references = null, threadId = null, signal } = {}) {
    const configured = this._getEffectiveAccounts()
    if (configured.length === 0) return this._notConfiguredResponse()
    if (!isValidEmailAddress(to)) {
      return { ok: false, verified: false, state: 'failed', code: 'invalid_recipient', error: 'Qabul qiluvchi email manzili yaroqsiz.' }
    }
    const cleanBody = String(body ?? '').trim()
    if (!cleanBody) {
      return { ok: false, verified: false, state: 'failed', code: 'empty_body', error: 'Xat matni bo‘sh.' }
    }
    const resolvedEmail = resolveAccountQuery(fromAccount, configured) || configured[0].email
    const target = configured.find((a) => a.email === resolvedEmail)
    if (!target) {
      return { ok: false, verified: false, state: 'failed', code: 'account_not_configured', error: 'Jo‘natuvchi Gmail akkaunti ulanmagan.' }
    }
    try {
      if (target.authMode === 'oauth2') {
        return await this.oauthSendFn({
          email: target.email,
          credentials: target.credentials,
          token: target.token,
          onTokenUpdated: (em, t) => this.saveOAuthToken(em, t),
          displayName: target.displayName || 'Firdavs',
          to: String(to).trim(),
          subject: String(subject || 'Xabar').trim(),
          body: cleanBody,
          inReplyTo,
          references,
          threadId,
          signal,
        })
      }
      return await this.sendFn({
        email: target.email,
        appPassword: target.appPassword,
        displayName: target.displayName || 'Firdavs',
        to: String(to).trim(),
        subject: String(subject || 'Xabar').trim(),
        body: cleanBody,
        inReplyTo,
        references,
        signal,
      })
    } catch (err) {
      return {
        ok: false,
        verified: false,
        state: 'failed',
        code: 'send_failed',
        error: String(err?.message ?? err).includes('535')
          ? 'SMTP avtorizatsiya xatosi — App Password’ni tekshiring.'
          : String(err?.message ?? err).slice(0, 160),
      }
    }
  }

  async markRead({ account = null, messageIds = null, maxMessages = 5000, signal } = {}) {
    const configured = this._getEffectiveAccounts()
    if (configured.length === 0) return this._notConfiguredResponse()
    const resolvedEmail = resolveAccountQuery(account, configured)
    const targets = resolvedEmail ? configured.filter((a) => a.email === resolvedEmail) : configured
    if (targets.length === 0) {
      return { ok: false, verified: false, state: 'failed', error: `"${account}" akkaunti topilmadi.` }
    }
    const results = await Promise.all(
      targets.map(async (acc) => {
        if (acc.authMode !== 'oauth2') {
          return { ok: false, verified: false, email: acc.email, error: 'O‘qilgan deb belgilash uchun OAuth2 ulanish kerak.' }
        }
        try {
          return await this.oauthMarkReadFn({
            email: acc.email,
            credentials: acc.credentials,
            token: acc.token,
            onTokenUpdated: (em, t) => this.saveOAuthToken(em, t),
            messageIds,
            maxMessages,
            signal,
          })
        } catch (err) {
          return { ok: false, verified: false, email: acc.email, error: String(err?.message ?? err).slice(0, 160) }
        }
      }),
    )
    const anyOk = results.some((r) => r.ok)
    const totalMarked = results.reduce((sum, r) => sum + (Number(r.markedCount) || 0), 0)
    const needsScope = results.some((r) => String(r.error || '').includes('gmail.modify'))
    return {
      ok: anyOk,
      verified: results.every((r) => r.ok && r.verified),
      state: anyOk ? 'verified' : 'failed',
      ...(needsScope ? { code: 'gmail_modify_scope_missing' } : {}),
      results,
      totalMarked,
    }
  }
}

export const defaultGmailService = new GmailService()
