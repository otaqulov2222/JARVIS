/**
 * Provider-independent Agent Orchestrator.
 *
 * Implements a bounded multi-step loop:
 *   user request → intent detection → model reasoning → normalized tool calls
 *   → local policy + human approval gate → tool result feedback → verification
 *   → final spoken/displayed response.
 *
 * Guarantees:
 *   - Bounded steps (`maxSteps`) & execution deadline (`maxExecutionMs`).
 *   - Infinite tool loops are stopped cleanly.
 *   - Conversation history lives in `MemoryStore`, surviving provider switches.
 *   - All tool calls run strictly inside the local `ToolRegistry`.
 */

import { ERROR_CODES, ProviderError } from './errors.mjs'
import { detectMultilingualIntent, resolveLanguageTurn } from '../language/language-router.mjs'
import { buildUzbekSystemPrompt } from '../language/uzbek-prompt.mjs'

export const TASK_STATES = Object.freeze({
  CREATED: 'CREATED',
  PLANNING: 'PLANNING',
  WAITING_PERMISSION: 'WAITING_PERMISSION',
  EXECUTING: 'EXECUTING',
  VERIFYING: 'VERIFYING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
})

const TOOL_FREE_INTENTS = new Set([
  'greeting',
  'capability_query',
  'thanks',
  'memory_recall',
  'stop_speaking',
  'conversation',
  'followup',
])

/** Detect leaked textual <tool_call> / <function=...> / <parameter=...> markup in model text. */
export function detectTextualToolCallMarkup(text = '') {
  const s = String(text ?? '')
  return /<\s*\/?\s*tool_call\b|<\s*function\s*=|<\s*parameter\s*=/i.test(s)
}

/**
 * Validate one native structured tool call against ToolRegistry allowlist & required schema fields.
 * Never executes unregistered tools or malformed `_raw` argument payloads.
 */
export function validateStructuredToolCall(call, toolRegistry) {
  if (!call || typeof call !== 'object' || typeof call.name !== 'string' || !call.name.trim()) {
    return { ok: false, code: 'invalid_tool_call', error: 'Vosita chaqiruvi nomi yaroqsiz.' }
  }
  const def = toolRegistry?.tools?.get?.(call.name)
  if (!def) {
    return { ok: false, code: 'unregistered_tool', error: `Ro‘yxatda bo‘lmagan vosita bloklandi: "${call.name}".` }
  }
  if (!call.arguments || typeof call.arguments !== 'object' || Array.isArray(call.arguments)) {
    return { ok: false, code: 'invalid_tool_args', error: `"${call.name}" parametrlari obyekt formatida emas.` }
  }
  if (Object.prototype.hasOwnProperty.call(call.arguments, '_raw')) {
    return { ok: false, code: 'malformed_tool_args', error: `"${call.name}" parametrlari JSON sifatida yaroqsiz.` }
  }
  const reqFields = Array.isArray(def.parameters?.required) ? def.parameters.required : []
  for (const field of reqFields) {
    const val = call.arguments[field]
    if (val === undefined || val === null || (typeof val === 'string' && !val.trim())) {
      return {
        ok: false,
        code: 'missing_required_param',
        error: `"${call.name}" uchun majburiy "${field}" parametri yetishmayapti.`,
      }
    }
  }
  return { ok: true, id: call.id || `call_${Date.now().toString(36)}`, name: call.name, arguments: call.arguments }
}

/** Lightweight multilingual intent classification for telemetry & task history. */
export function detectIntent(text) {
  return detectMultilingualIntent(text)
}

export class AgentOrchestrator {
  constructor({
    router,
    memory,
    toolRegistry,
    systemPrompt = '',
    allowWrites = false,
    defaultLanguage = 'uz-Latn',
    allowLanguageSwitch = true,
    useUzbekPrompt = false,
    fastLocalRouting = true,
    maxSteps = 6,
    maxExecutionMs = 60_000,
  }) {
    this.router = router
    this.memory = memory
    this.toolRegistry = toolRegistry
    this.systemPrompt = systemPrompt
    this.allowWrites = Boolean(allowWrites)
    this.defaultLanguage = defaultLanguage
    this.allowLanguageSwitch = Boolean(allowLanguageSwitch)
    this.useUzbekPrompt = Boolean(useUzbekPrompt)
    this.fastLocalRouting = Boolean(fastLocalRouting)
    this.maxSteps = maxSteps
    this.maxExecutionMs = maxExecutionMs
  }

  /**
   * Fast deterministic routing for crystal-clear simple intents — eliminates
   * multi-second cloud LLM round-trips while keeping full honesty & verification.
   */
  async _tryFastLocalRoute({ langTurn, onEvent, signal }) {
    if (!this.fastLocalRouting || !this.useUzbekPrompt) return null
    if (signal?.aborted) return null
    const { intent, extractedParameters: p, ambiguityStatus, clarificationQuestion, outputLanguage } = langTurn
    const isEn = outputLanguage === 'en'
    const isRu = outputLanguage === 'ru'

    // 1. Instant greeting (< 5 ms, zero LLM call, zero tools).
    if (intent === 'greeting' && ambiguityStatus === 'clear') {
      return {
        text: isEn ? 'Hello. How can I help you?' : isRu ? 'Привет. Чем могу помочь?' : 'Salom. Qanday yordam beray?',
        tools: [],
      }
    }

    // 1b. Honest, natural capability & owner identity self-description (< 5 ms, zero LLM call, ZERO Windows tools!).
    if (intent === 'capability_query') {
      const lowerQ = `${langTurn.searchText ?? ''} ${langTurn.rawTranscript ?? ''}`.toLowerCase()
      if (/(egang|egasi|dasturchi|yaratgan|yaratdi|men\s+kimman|ismim|owner|owns\s+you|created\s+you|made\s+you|who\s+are\s+you|sen\s+kimsan|владелец|создал|кто\s+ты)/i.test(lowerQ)) {
        return {
          text: isEn
            ? 'I am JARVIS. My owner and developer is Firdavs.'
            : isRu
              ? 'Я JARVIS. Мой владелец и разработчик — Фирдавс (Firdavs).'
              : 'Men JARVISman. Egam va dasturchim — Firdavs.',
          tools: [],
        }
      }
      return {
        text: isEn
          ? 'I can answer questions in Uzbek, Russian, and English, keep track of our conversation, check your RAM, CPU, and C: drive space, create, edit, move, and recycle user files on C:, and open installed apps like Telegram, Chrome, Edge, Cursor, or Antigravity. Permanent deletion, shell commands, and system-changing actions stay off unless you explicitly allow them.'
          : isRu
            ? 'Я могу отвечать на узбекском, русском и английском языках, помнить контекст нашего диалога, проверять RAM, CPU и свободное место на диске C:, создавать, редактировать, перемещать и отправлять в корзину пользовательские файлы на C:, а также открывать установленные программы, например Telegram, Chrome, Cursor или Antigravity. Безвозвратное удаление, shell и системные изменения отключены.'
            : 'Savollaringizga o‘zbek, rus va ingliz tillarida javob beraman, suhbatimiz davomini eslab qolaman, RAM, CPU va C: disk holatini tekshiraman, C: diskdagi foydalanuvchi fayllarini yaratib, tahrirlab, ko‘chirib va Savatchaga o‘chira olaman hamda Telegram, Chrome, Edge, Cursor va Antigravity kabi o‘rnatilgan dasturlarni ochib bera olaman. Doimiy o‘chirish, shell buyruqlari va tizim sozlamalarini o‘zgartirish amallari alohida ruxsat talab qiladi.',
        tools: [],
      }
    }

    // 1b2. Natural acknowledgement for thanks (< 2 ms, zero LLM call, zero tools).
    if (intent === 'thanks') {
      return {
        text: isEn
          ? 'You are welcome. Let me know if you need anything else.'
          : isRu
            ? 'Пожалуйста. Если понадобится помощь, я рядом.'
            : 'Arzimaydi. Yana biror yordam kerak bo‘lsa, ayting.',
        tools: [],
      }
    }

    // 1b3. Fast deterministic concise-repeat / explanation follow-up when prior assistant message exists.
    if (intent === 'followup') {
      const lowerRaw = String(langTurn.rawTranscript ?? '').toLowerCase()
      const msgs = this.memory.getMessages?.() ?? []
      const lastAssistant = [...msgs].reverse().find((m) => m.role === 'assistant' && m.content?.trim())
      if (lastAssistant && /(qisqaroq|qisqa\s+qilib|shorter)/i.test(lowerRaw)) {
        const firstSentence = lastAssistant.content.trim().split(/(?<=[.!?])\s+/)[0] || lastAssistant.content.trim().slice(0, 140)
        return {
          text: isEn ? `In short: ${firstSentence}` : isRu ? `Коротко: ${firstSentence}` : `Qisqacha: ${firstSentence}`,
          tools: [],
        }
      }
      if (/(nima\s+uchun\s+(?:bu|bunday|shunday)\s+javob|nega\s+(?:bunday|shunday)\s+(?:javob|deding)|why\s+did\s+you\s+(?:say|choose))/i.test(lowerRaw)) {
        const lastTask = this.memory.getTaskHistory?.(1)?.[0]
        const basis = lastTask?.intent ? lastTask.intent : 'suhbat konteksti'
        return {
          text: isEn
            ? `I answered based on your previous request and the verified local context (${basis}).`
            : isRu
              ? `Я ответил исходя из вашего предыдущего запроса и проверенного локального контекста (${basis}).`
              : `Oldingi savolingiz mazmuni va tasdiqlangan mahalliy natija (${basis}) asosida shunday javob berdim.`,
          tools: [],
        }
      }
    }

    // 1c. Honest conversation memory recall (< 5 ms, retrieves real prior user turns!).
    if (intent === 'memory_recall') {
      const prev = this.memory.getRecentUserMessages?.({ skipLatest: 1, limit: 3 }) ?? []
      if (prev.length === 0) {
        return {
          text: isEn
            ? 'I do not have any earlier message from you in this session yet.'
            : isRu
              ? 'В этой сессии пока нет ваших предыдущих сообщений.'
              : "Ushbu sessiyada hali oldingi xabaringiz yo‘q.",
          tools: [],
        }
      }
      const last = prev[0].content
      return {
        text: isEn
          ? `Your previous message was: "${last}".`
          : isRu
            ? `Ваше предыдущее сообщение: «${last}».`
            : `Oldingi gaplaringizdan oxirgisi: "${last}".`,
        tools: [],
      }
    }

    // 2. Instant stop acknowledgement.
    if (intent === 'stop_speaking') {
      return {
        text: isEn ? 'Stopped.' : isRu ? 'Остановился.' : 'To‘xtatdim.',
        tools: [],
      }
    }

    // 3. Telegram send — clarify immediately when missing/bulk/ambiguous; otherwise execute via scoped adapter.
    if (intent === 'telegram_send' && this.toolRegistry) {
      if (ambiguityStatus !== 'clear' && clarificationQuestion) {
        return { text: clarificationQuestion, tools: [] }
      }
      if (ambiguityStatus === 'clear' && p.contact && p.message) {
        onEvent?.({ type: 'tool', name: 'telegram_send_message' })
        const outcome = await this.toolRegistry.execute(
          'telegram_send_message',
          {
            contact: p.contact,
            message: p.message,
            isGroupOrBulk: Boolean(p.isGroupOrBulk),
            isSelfChat: Boolean(p.isSelfChat),
          },
          { signal },
        )
        const d = outcome?.data ?? {}
        if (outcome?.verified) {
          return {
            text: `Telegram orqali ${p.contact}ga "${p.message}" xabari yuborildi va tasdiqlandi.`,
            tools: ['telegram_send_message'],
            taskState: TASK_STATES.COMPLETED,
            verified: true,
          }
        }
        return {
          text: outcome?.error || d?.error || d?.note || `Telegram xabari hali tasdiqlanmadi (${outcome?.state ?? 'failed'}).`,
          tools: ['telegram_send_message'],
          taskState: TASK_STATES.FAILED,
          verified: false,
          error: outcome?.error || d?.error || d?.note || 'Telegram delivery not verified.',
        }
      }
    }

    // 4. Direct read-only RAM/CPU system check (zero LLM call, zero unrelated permission prompts!).
    if (intent === 'system_inspect' && ambiguityStatus === 'clear' && this.toolRegistry && !p.app && !p.project) {
      const lower = `${langTurn.searchText} ${langTurn.rawTranscript}`.toLowerCase()
      if (/(xotira|ram|memory|cpu|tizim|system|batareya|holat|память|памяти|оперативной|оперативная|процессор|система)/.test(lower)) {
        onEvent?.({ type: 'tool', name: 'system_info' })
        const outcome = await this.toolRegistry.execute('system_info', {}, { signal })
        if (outcome?.ok && outcome.data) {
          const d = outcome.data
          const totalGb = (Number(d.totalMemoryMB) / 1024).toFixed(1)
          const freeGb = (Number(d.freeMemoryMB) / 1024).toFixed(1)
          const usedPct = d.totalMemoryMB
            ? Math.round(((d.totalMemoryMB - d.freeMemoryMB) / d.totalMemoryMB) * 100)
            : 0
          return {
            text: isEn
              ? `Memory: ${freeGb} GB free of ${totalGb} GB (${usedPct}% used), ${d.cpus} CPU threads.`
              : isRu
                ? `Память: свободно ${freeGb} ГБ из ${totalGb} ГБ (занято ${usedPct}%), ${d.cpus} потоков CPU.`
                : `Xotira: ${totalGb} GB dan ${freeGb} GB bo‘sh (${usedPct}% band), ${d.cpus} ta CPU oqimi.`,
            tools: ['system_info'],
          }
        }
      }
    }

    // 5. Single clear verified T1 desktop app launch/focus (zero LLM call, zero per-launch prompt!).
    if (
      intent === 'open_resource' &&
      ambiguityStatus === 'clear' &&
      p.app &&
      !p.url &&
      !p.project &&
      !p.fileName &&
      this.toolRegistry
    ) {
      const words = langTurn.searchText.trim().split(/\s+/).filter(Boolean)
      if (words.length <= 5) {
        onEvent?.({ type: 'tool', name: 'open_approved_app' })
        const outcome = await this.toolRegistry.execute('open_approved_app', { app: p.app }, { signal })
        const d = outcome?.data ?? {}
        if (outcome?.ok && outcome.verified) {
          const verb = d.action === 'focused_existing' ? 'oldindan ochiq oynaga o‘tildi' : 'ochildi va tasdiqlandi'
          return {
            text: isEn
              ? `${d.displayName ?? p.app} is open and verified (PID ${d.pid}, HWND ${d.hwnd}).`
              : `${d.displayName ?? p.app} ${verb}.`,
            tools: ['open_approved_app'],
          }
        }
        if (outcome?.ok && !outcome.verified) {
          return {
            text: `${d.displayName ?? p.app} ishga tushirish so‘raldi, lekin oyna hali tasdiqlanmadi (${d.desktopNote || 'oyna ko‘rinmadi'}).`,
            tools: ['open_approved_app'],
          }
        }
        return {
          text: outcome?.error || `${p.app} dasturini ochib bo‘lmadi.`,
          tools: ['open_approved_app'],
        }
      }
    }

    return null
  }

  _buildSystemPrompt(outputLanguage = 'uz-Latn', { toolsAvailable = true } = {}) {
    const context = this.memory.buildContextBlock()
    const capabilities =
      this.toolRegistry?.permissionStore?.getCapabilities?.() ??
      this.toolRegistry?.approval?.permissionStore?.getCapabilities?.() ??
      null
    const base = this.useUzbekPrompt
      ? buildUzbekSystemPrompt({
          outputLanguage,
          allowWrites: this.allowWrites,
          capabilities,
          toolsAvailable,
          baseExtra: this.systemPrompt,
        })
      : this.systemPrompt.trim()
    const parts = [base]
    if (context) parts.push(context)
    return parts.filter(Boolean).join('\n\n')
  }

  async runTurn({
    userText,
    provider = null,
    model = null,
    language = null,
    signal,
    onEvent,
  }) {
    const startedAt = Date.now()
    const deadline = startedAt + this.maxExecutionMs
    const taskId = `task_${startedAt.toString(36)}_${Math.random().toString(36).slice(2, 6)}`
    const taskLifecycle = []
    let taskState = TASK_STATES.CREATED
    const transition = (next) => {
      taskState = next
      taskLifecycle.push({ state: next, at: Date.now() })
      onEvent?.({ type: 'task_state', taskId, state: next })
    }
    transition(TASK_STATES.PLANNING)

    const preferredLanguage =
      language ?? this.memory.getPreferences?.()?.language ?? this.defaultLanguage
    const langTurn = resolveLanguageTurn({
      userText,
      preferredLanguage,
      defaultLanguage: this.defaultLanguage,
      allowLanguageSwitch: this.allowLanguageSwitch,
    })
    const intent = langTurn.intent
    const invokedTools = []
    // NEVER expose Windows/computer tools on pure conversation, capability, or memory questions!
    const toolSchemas =
      this.toolRegistry && !TOOL_FREE_INTENTS.has(intent)
        ? this.toolRegistry.getSchemas()
        : []

    if (langTurn.explicitSwitch && this.memory.setPreference) {
      this.memory.setPreference('language', langTurn.explicitSwitch)
    }

    // Persist normalized user message in provider-independent conversation memory
    // while keeping rawTranscript intact in returned turn metadata.
    this.memory.addMessage({ role: 'user', content: langTurn.normalizedTranscript || userText })

    let finalText = ''
    let activeProvider = null
    let activeModel = null
    let routingMode = 'llm'
    let totalUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
    let verifiedOutcome = false
    let failedToolError = null
    let failoverOccurred = false
    let nativeToolCallsReturned = 0
    const selectedProvider = provider ?? this.router?.getSelectedProvider?.() ?? 'auto'

    try {
      const fast = await this._tryFastLocalRoute({ langTurn, onEvent, signal })
      if (fast) {
        routingMode = 'deterministic_fast'
        activeProvider = 'local-fast'
        activeModel = 'deterministic-router'
        finalText = fast.text
        verifiedOutcome = Boolean(fast.verified)
        if (fast.taskState === TASK_STATES.FAILED) {
          failedToolError = fast.error ?? fast.text
        }
        for (const t of fast.tools) invokedTools.push(t)
        if (finalText) onEvent?.({ type: 'text', delta: finalText, provider: activeProvider, model: activeModel })
        this.memory.addMessage({
          role: 'assistant',
          content: finalText,
          provider: activeProvider,
          model: activeModel,
        })
      } else for (let step = 0; step < this.maxSteps; step++) {
        if (signal?.aborted) {
          throw new ProviderError({
            code: ERROR_CODES.CANCELLED,
            message: 'Turn cancelled.',
            provider: activeProvider ?? 'orchestrator',
          })
        }
        if (Date.now() > deadline) {
          throw new ProviderError({
            code: ERROR_CODES.TIMEOUT,
            message: 'Agent execution time limit reached.',
            provider: activeProvider ?? 'orchestrator',
          })
        }

        const res = await this.router.chat({
          messages: this.memory.getMessages(),
          systemPrompt: this._buildSystemPrompt(langTurn.outputLanguage, { toolsAvailable: toolSchemas.length > 0 }),
          tools: toolSchemas,
          provider,
          model,
          stream: true,
          signal,
          onEvent,
        })

        activeProvider = res.provider
        activeModel = res.model
        if (Array.isArray(res.attempts) && res.attempts.length > 0) {
          failoverOccurred = true
        }
        if (res.usage) {
          totalUsage.promptTokens += res.usage.promptTokens ?? 0
          totalUsage.completionTokens += res.usage.completionTokens ?? 0
          totalUsage.totalTokens += res.usage.totalTokens ?? 0
        }

        const toolCalls = Array.isArray(res.toolCalls) ? res.toolCalls : []
        nativeToolCallsReturned += toolCalls.length
        const rawResText = String(res.text ?? '')

        // Phase 2.3.5 safety gate: NEVER display raw <tool_call> XML markup as a normal answer
        // and NEVER mark the task COMPLETED when the model emitted textual tool markup!
        if (toolCalls.length === 0 && detectTextualToolCallMarkup(rawResText)) {
          const safeFailure =
            langTurn.outputLanguage === 'en'
              ? 'Action was not executed: the model returned malformed textual tool-call markup instead of a structured tool call.'
              : langTurn.outputLanguage === 'ru'
                ? 'Действие не выполнено: модель вернула текстовую разметку <tool_call> вместо структурированного вызова.'
                : 'Amal bajarilmadi: model strukturalangan vosita chaqiruvi o‘rniga matnli <tool_call> ko‘rinishini qaytardi.'
          transition(TASK_STATES.FAILED)
          this.memory.addMessage({
            role: 'assistant',
            content: safeFailure,
            provider: res.provider,
            model: res.model,
          })
          this.memory.recordTask({
            intent,
            provider: activeProvider,
            model: activeModel,
            tools: invokedTools,
            status: TASK_STATES.FAILED,
            summary: 'Blocked raw textual <tool_call> markup from model content.',
          })
          return {
            taskId,
            taskState: TASK_STATES.FAILED,
            taskLifecycle,
            text: safeFailure,
            provider: activeProvider,
            model: activeModel,
            tools: invokedTools,
            intent,
            blockedTextualToolCall: true,
            language: {
              input: langTurn.detection.language,
              script: langTurn.detection.script,
              confidence: langTurn.detection.confidence,
              mixed: langTurn.detection.mixed,
              output: langTurn.outputLanguage,
              explicitSwitch: langTurn.explicitSwitch,
              techTerms: langTurn.detection.techTerms,
            },
            understanding: {
              rawTranscript: langTurn.rawTranscript,
              normalizedTranscript: langTurn.normalizedTranscript,
              resolvedEntities: langTurn.resolvedEntities,
              extractedParameters: langTurn.extractedParameters,
              confidence: langTurn.confidence,
              ambiguityStatus: langTurn.ambiguityStatus,
              clarificationQuestion: langTurn.clarificationQuestion,
            },
            usage: totalUsage,
            routingMode,
            latencyMs: Date.now() - startedAt,
          }
        }

        if (rawResText && !detectTextualToolCallMarkup(rawResText)) {
          finalText = finalText ? `${finalText}\n${rawResText}` : rawResText
        }

        // Save assistant turn in memory (with normalized toolCalls if any).
        this.memory.addMessage({
          role: 'assistant',
          content: detectTextualToolCallMarkup(rawResText) ? '' : rawResText,
          toolCalls: toolCalls.length ? toolCalls : undefined,
          provider: res.provider,
          model: res.model,
        })

        if (!toolCalls.length || !this.toolRegistry) {
          break
        }

        // Execute each tool call strictly through allowlist/schema check + local policy + approval engine WITH AbortSignal!
        transition(TASK_STATES.EXECUTING)
        for (const call of toolCalls) {
          if (signal?.aborted) {
            throw new ProviderError({
              code: ERROR_CODES.CANCELLED,
              message: 'Turn cancelled before tool execution.',
              provider: activeProvider ?? 'orchestrator',
            })
          }
          const validCall = validateStructuredToolCall(call, this.toolRegistry)
          if (!validCall.ok) {
            const badOutcome = {
              ok: false,
              state: 'failed',
              verified: false,
              code: validCall.code,
              error: validCall.error,
            }
            this.memory.addMessage({
              role: 'tool',
              toolCallId: call?.id ?? `invalid_${Date.now().toString(36)}`,
              name: String(call?.name ?? 'unknown'),
              content: JSON.stringify(badOutcome),
            })
            continue
          }
          invokedTools.push(validCall.name)
          onEvent?.({ type: 'tool', name: validCall.name, id: validCall.id })
          const outcome = await this.toolRegistry.execute(validCall.name, validCall.arguments, { signal })
          if (signal?.aborted || outcome?.state === 'cancelled') {
            throw new ProviderError({
              code: ERROR_CODES.CANCELLED,
              message: 'Tool execution cancelled.',
              provider: activeProvider ?? 'orchestrator',
            })
          }
          if (outcome?.ok === false) {
            failedToolError = outcome.error || `${validCall.name} failed.`
            verifiedOutcome = false
          } else if (validCall.name === 'telegram_send_message') {
            if (outcome?.verified === true) {
              verifiedOutcome = true
            } else {
              failedToolError = outcome?.data?.error || outcome?.data?.note || 'Telegram delivery not verified.'
              verifiedOutcome = false
            }
          } else if (outcome?.verified === true) {
            verifiedOutcome = true
          }
          this.memory.addMessage({
            role: 'tool',
            toolCallId: validCall.id,
            name: validCall.name,
            content: JSON.stringify(outcome),
          })
        }
        transition(TASK_STATES.VERIFYING)

        // If this was the final allowed step, stop before calling the model again.
        if (step === this.maxSteps - 1) {
          if (!finalText) {
            finalText = 'Step limit reached before finishing the response.'
            onEvent?.({ type: 'text', delta: finalText })
          }
        }
      }

      if (signal?.aborted) {
        throw new ProviderError({
          code: ERROR_CODES.CANCELLED,
          message: 'Turn cancelled.',
          provider: activeProvider ?? 'orchestrator',
        })
      }
      transition(failedToolError ? TASK_STATES.FAILED : TASK_STATES.COMPLETED)
      this.memory.recordTask({
        intent,
        provider: activeProvider,
        model: activeModel,
        tools: invokedTools,
        status: taskState,
        summary: failedToolError || finalText,
      })

      return {
        taskId,
        taskState,
        taskLifecycle,
        verified: failedToolError ? false : verifiedOutcome,
        ...(failedToolError ? { error: failedToolError } : {}),
        selectedProvider,
        actualProvider: activeProvider,
        actualModel: activeModel,
        failoverOccurred,
        nativeToolCallsReturned,
        toolExecuted: invokedTools.length > 0,
        text: finalText.trim(),
        provider: activeProvider,
        model: activeModel,
        tools: invokedTools,
        intent,
        language: {
          input: langTurn.detection.language,
          script: langTurn.detection.script,
          confidence: langTurn.detection.confidence,
          mixed: langTurn.detection.mixed,
          output: langTurn.outputLanguage,
          explicitSwitch: langTurn.explicitSwitch,
          techTerms: langTurn.detection.techTerms,
        },
        understanding: {
          rawTranscript: langTurn.rawTranscript,
          normalizedTranscript: langTurn.normalizedTranscript,
          resolvedEntities: langTurn.resolvedEntities,
          extractedParameters: langTurn.extractedParameters,
          confidence: langTurn.confidence,
          ambiguityStatus: langTurn.ambiguityStatus,
          clarificationQuestion: langTurn.clarificationQuestion,
        },
        usage: totalUsage,
        routingMode,
        latencyMs: Date.now() - startedAt,
      }
    } catch (err) {
      const isCancelled = signal?.aborted || err?.code === ERROR_CODES.CANCELLED
      transition(isCancelled ? TASK_STATES.CANCELLED : TASK_STATES.FAILED)
      this.memory.recordTask({
        intent,
        provider: activeProvider ?? err?.provider ?? null,
        model: activeModel ?? err?.model ?? null,
        tools: invokedTools,
        status: taskState,
        summary: err?.message ?? String(err),
      })
      throw err
    }
  }
}
