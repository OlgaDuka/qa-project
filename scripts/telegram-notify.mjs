#!/usr/bin/env node
/**
 * Уведомление о результате CI в Telegram.
 *
 * Скрипт отправляет сообщение со сводкой тестов и прикладывает HTML-отчёт Jest
 * документом. Если секреты TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID не заданы
 * (например, в PR из форка), уведомление молча пропускается и CI не падает.
 *
 * Переменные окружения:
 * - TELEGRAM_BOT_TOKEN — токен бота от @BotFather (обязателен);
 * - TELEGRAM_CHAT_ID — id чата/канала или @username (обязателен);
 * - TELEGRAM_MESSAGE_THREAD_ID — id темы в супергруппе (необязателен);
 * - TELEGRAM_API_BASE — адрес Bot API, по умолчанию https://api.telegram.org;
 * - REPORT_PATH — путь к HTML-отчёту (по умолчанию reports/jest-html-report.html);
 * - SUMMARY_PATH — путь к JSON-сводке Jest (по умолчанию reports/jest-results.json);
 * - TEST_OUTCOME / QUALITY_OUTCOME — результаты job'ов GitHub Actions;
 * - PAGES_URL — ссылка на опубликованный HTML-отчёт (необязательна);
 * - NOTIFY_ON — always (по умолчанию) или failure;
 * - DRY_RUN=1 — напечатать сообщение, не обращаясь к Telegram.
 */

import { appendFileSync, existsSync, readFileSync, statSync } from 'node:fs'
import { basename, relative, resolve } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

const MAX_MESSAGE_LENGTH = 4096
const MAX_CAPTION_LENGTH = 1024
const MAX_FAILED_TESTS = 7
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024
const DEFAULT_REPORT_PATH = 'reports/jest-html-report.html'
const DEFAULT_SUMMARY_PATH = 'reports/jest-results.json'

/** Читает переменную окружения и обрезает пробелы. */
function readEnv(env, name, fallback = '') {
  const value = env[name]
  return typeof value === 'string' && value.trim() ? value.trim() : fallback
}

/** Экранирует текст для parse_mode=HTML. */
function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

/** Обрезает строку до maxLength символов, добавляя многоточие. */
function shorten(value, maxLength) {
  const text = String(value ?? '')
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text
}

/** Возвращает текст ошибки вместе с причиной (например, DNS/ECONNRESET). */
function describeError(error) {
  if (!(error instanceof Error)) return String(error)
  const cause = error.cause
  const causeMessage = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : ''
  return causeMessage && !error.message.includes(causeMessage) ? `${error.message} (${causeMessage})` : error.message
}

/** Приводит id темы к числу, если это возможно. */
function toThreadId(value) {
  const number = Number(value)
  return Number.isInteger(number) && number > 0 ? number : value
}

/** Читает JSON-сводку Jest; при ошибке возвращает null. */
function readJestSummary(path) {
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

/** Собирает статистику и список упавших тестов из JSON-отчёта Jest. */
export function collectStats(summary) {
  if (!summary || typeof summary !== 'object') return null

  const testResults = Array.isArray(summary.testResults) ? summary.testResults : []
  const assertions = testResults.flatMap((file) => (Array.isArray(file.assertionResults) ? file.assertionResults : []))
  const countByStatus = (status) => assertions.filter((assertion) => assertion.status === status).length

  const failedTests = []
  for (const file of testResults) {
    const filePath = typeof file.name === 'string' ? file.name : ''
    const fileLabel = filePath ? relative(process.cwd(), filePath).replaceAll('\\', '/') : ''
    for (const assertion of Array.isArray(file.assertionResults) ? file.assertionResults : []) {
      if (assertion.status !== 'failed') continue
      const title = assertion.fullName || assertion.title || 'без названия'
      failedTests.push(fileLabel ? `${fileLabel} › ${title}` : title)
    }
  }

  const starts = testResults.map((file) => Number(file.startTime)).filter(Number.isFinite)
  const ends = testResults.map((file) => Number(file.endTime)).filter(Number.isFinite)
  let durationMs = 0
  if (Number.isFinite(Number(summary.startTime)) && ends.length > 0) {
    durationMs = Math.max(...ends) - Number(summary.startTime)
  } else if (starts.length > 0 && ends.length > 0) {
    durationMs = Math.max(...ends) - Math.min(...starts)
  }

  return {
    total: Number(summary.numTotalTests ?? assertions.length),
    passed: Number(summary.numPassedTests ?? countByStatus('passed')),
    failed: Number(summary.numFailedTests ?? countByStatus('failed')),
    pending: Number(summary.numPendingTests ?? countByStatus('pending')),
    durationMs: Number.isFinite(durationMs) ? Math.max(durationMs, 0) : 0,
    failedTests,
  }
}

/** Форматирует длительность в минутах и секундах. */
function formatDuration(durationMs) {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return '—'
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000))
  if (totalSeconds < 60) return `${totalSeconds} с`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return seconds > 0 ? `${minutes} мин ${seconds} с` : `${minutes} мин`
}

/** Определяет общий статус CI по результатам job'ов. */
function resolveStatus(testOutcome, qualityOutcome, deployOutcome, testJobStatus) {
  if (testOutcome === 'failure') return { key: 'failure', emoji: '❌', label: 'Тесты упали' }
  if (testOutcome === 'cancelled') return { key: 'cancelled', emoji: '⚪', label: 'CI отменён' }
  if (testJobStatus === 'failure' && testOutcome !== 'success') {
    return { key: 'failure', emoji: '❌', label: 'CI упал до запуска тестов' }
  }
  if (testOutcome !== 'success') return { key: 'unknown', emoji: '⚪', label: 'Тесты не запускались' }
  if (qualityOutcome === 'failure') {
    return { key: 'failure', emoji: '⚠️', label: 'Тесты прошли, проверки качества упали' }
  }
  if (testJobStatus === 'failure') {
    return { key: 'failure', emoji: '⚠️', label: 'Тесты прошли, но job CI упал (артефакты/отчёт)' }
  }
  if (deployOutcome === 'failure') {
    return { key: 'failure', emoji: '⚠️', label: 'Тесты прошли, но HTML-отчёт не опубликован' }
  }
  return { key: 'success', emoji: '✅', label: 'CI пройден' }
}

/** Подпись для результата job'а проверок. */
function formatQuality(outcome) {
  const labels = {
    success: '✅ пройдены',
    failure: '❌ упали',
    cancelled: '⚪ отменены',
    skipped: '⏭ пропущены',
  }
  return labels[outcome] ?? '—'
}

/** Собирает HTML-сообщение для Telegram. */
function buildMessage({ context, stats, status, qualityOutcome, pagesUrl }) {
  const lines = []
  lines.push(`<b>${escapeHtml(context.repo)}</b> · CI #${escapeHtml(context.runNumber)}`)
  lines.push(`${status.emoji} <b>${escapeHtml(status.label)}</b>`)
  lines.push('')
  lines.push(`Ветка: <code>${escapeHtml(context.branch)}</code>`)

  if (context.shortSha) {
    const commit = context.commitMessage
      ? `<code>${escapeHtml(context.shortSha)}</code> — ${escapeHtml(shorten(context.commitMessage, 80))}`
      : `<code>${escapeHtml(context.shortSha)}</code>`
    lines.push(`Коммит: ${commit}`)
  }
  if (context.actor) lines.push(`Автор: ${escapeHtml(context.actor)}`)

  lines.push('')
  if (stats) {
    lines.push(
      `Тесты: ${stats.total} · ✅ ${stats.passed} · ❌ ${stats.failed} · ⏭ ${stats.pending}` +
        ` · ⏱ ${formatDuration(stats.durationMs)}`
    )
  } else {
    lines.push('Тесты: сводка недоступна (запуск прерван или упал до старта тестов)')
  }
  if (qualityOutcome) lines.push(`Lint и типы: ${formatQuality(qualityOutcome)}`)

  if (stats?.failedTests.length) {
    lines.push('', '<b>Упавшие тесты:</b>')
    for (const [index, failedTest] of stats.failedTests.slice(0, MAX_FAILED_TESTS).entries()) {
      lines.push(`${index + 1}. ${escapeHtml(shorten(failedTest, 160))}`)
    }
    const rest = stats.failedTests.length - MAX_FAILED_TESTS
    if (rest > 0) lines.push(`… и ещё ${rest}`)
  }

  const links = []
  if (pagesUrl) links.push(`<a href="${escapeHtml(pagesUrl)}">HTML-отчёт</a>`)
  if (context.runUrl) links.push(`<a href="${escapeHtml(context.runUrl)}">Запуск CI</a>`)
  if (links.length > 0) lines.push('', links.join(' · '))

  const message = lines.join('\n')
  if (message.length <= MAX_MESSAGE_LENGTH) return message
  return `${message.slice(0, MAX_MESSAGE_LENGTH - 2)}\n…`
}

/** Собирает Markdown-сводку для страницы запуска GitHub Actions. */
function buildStepSummary({ context, stats, status, qualityOutcome, pagesUrl }) {
  const rows = [
    ['Статус', `${status.emoji} ${status.label}`],
    ['Ветка', context.branch],
    ['Коммит', context.shortSha || '—'],
    [
      'Тесты',
      stats
        ? `всего ${stats.total}, прошло ${stats.passed}, упало ${stats.failed}, пропущено ${stats.pending}`
        : 'нет данных',
    ],
    ['Длительность', stats ? formatDuration(stats.durationMs) : '—'],
    ['Lint и типы', qualityOutcome ? formatQuality(qualityOutcome) : '—'],
  ]

  const lines = [`## CI ${context.repo} #${context.runNumber}`, '', '| Параметр | Значение |', '| --- | --- |']
  for (const [name, value] of rows) lines.push(`| ${name} | ${String(value).replaceAll('|', '\\|')} |`)

  if (pagesUrl) lines.push('', `[HTML-отчёт](${pagesUrl})`)
  if (context.runUrl) lines.push('', `[Запуск CI](${context.runUrl})`)

  if (stats?.failedTests.length) {
    lines.push('', '### Упавшие тесты', '')
    for (const failedTest of stats.failedTests.slice(0, MAX_FAILED_TESTS)) lines.push(`- ${failedTest}`)
    const rest = stats.failedTests.length - MAX_FAILED_TESTS
    if (rest > 0) lines.push(`- … и ещё ${rest}`)
  }

  return `${lines.join('\n')}\n`
}

/** Записывает сводку на страницу запуска, если GitHub её ожидает. */
function writeStepSummary(env, markdown) {
  const path = readEnv(env, 'GITHUB_STEP_SUMMARY')
  if (!path) return
  try {
    appendFileSync(path, markdown, 'utf8')
  } catch (error) {
    console.warn(`::warning::Не удалось записать GITHUB_STEP_SUMMARY: ${error.message}`)
  }
}

/** Выполняет запрос к Bot API и разбирает ответ. */
async function telegramRequest({ apiBase, token, method, payload, headers, fetchImpl }) {
  const response = await fetchImpl(`${apiBase}/bot${token}/${method}`, {
    method: 'POST',
    body: payload,
    ...(headers ? { headers } : {}),
  })
  const raw = await response.text()
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    data = undefined
  }

  if (!response.ok || !data?.ok) {
    const description = data?.description ?? shorten(raw, 200)
    const error = new Error(`Telegram API ${method}: HTTP ${response.status}${description ? ` — ${description}` : ''}`)
    error.retryAfter = data?.parameters?.retry_after
    error.status = response.status
    throw error
  }
  return data?.result
}

/** Повторяет запрос при 429 Too Many Requests и временных сетевых ошибках. */
async function requestWithRetry(request, { logger, attempts = 3 }) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await request()
    } catch (error) {
      const retryAfter = Number(error?.retryAfter)
      const isRateLimit = Number.isFinite(retryAfter) && retryAfter > 0
      const isNetworkError = error?.name === 'TypeError' || Boolean(error?.cause)
      const isServerError = Number(error?.status) >= 500
      if (attempt >= attempts || (!isRateLimit && !isNetworkError && !isServerError)) throw error

      const delayMs = isRateLimit ? Math.min(retryAfter, 30) * 1000 : Math.min(1000 * 2 ** (attempt - 1), 8000)
      const reason = isRateLimit ? 'ограничение частоты' : isServerError ? 'ошибка сервера Telegram' : 'сетевая ошибка'
      logger.warn(`Telegram: ${reason} (${error.message}), повтор ${attempt + 1}/${attempts} через ${delayMs / 1000} с`)
      await new Promise((resolveDelay) => setTimeout(resolveDelay, delayMs))
    }
  }
}

/** Собирает контекст запуска из переменных GitHub Actions. */
function readContext(env) {
  const repo = readEnv(env, 'GITHUB_REPOSITORY', 'local/qa-project')
  const serverUrl = readEnv(env, 'GITHUB_SERVER_URL', 'https://github.com')
  const runId = readEnv(env, 'GITHUB_RUN_ID')
  const runUrl =
    readEnv(env, 'RUN_URL') || (runId ? `${serverUrl}/${repo}/actions/runs/${encodeURIComponent(runId)}` : '')
  const sha = readEnv(env, 'GITHUB_SHA')

  return {
    repo,
    runNumber: readEnv(env, 'GITHUB_RUN_NUMBER', readEnv(env, 'GITHUB_RUN_ID', '—')),
    runUrl,
    branch: readEnv(env, 'GITHUB_HEAD_REF', readEnv(env, 'GITHUB_REF_NAME', '—')),
    shortSha: sha ? sha.slice(0, 7) : '',
    commitMessage: readEnv(env, 'COMMIT_MESSAGE'),
    actor: readEnv(env, 'GITHUB_ACTOR'),
  }
}

/**
 * Отправляет уведомление. Возвращает результат, чтобы функцию можно было
 * использовать в тестах и вызывать не только из CLI.
 */
export async function notify({ env = process.env, fetchImpl = globalThis.fetch, logger = console } = {}) {
  const token = readEnv(env, 'TELEGRAM_BOT_TOKEN')
  const chatId = readEnv(env, 'TELEGRAM_CHAT_ID')
  const threadId = readEnv(env, 'TELEGRAM_MESSAGE_THREAD_ID')
  const apiBase = readEnv(env, 'TELEGRAM_API_BASE', 'https://api.telegram.org').replace(/\/+$/, '')
  const reportPath = resolve(readEnv(env, 'REPORT_PATH', DEFAULT_REPORT_PATH))
  const summaryPath = resolve(readEnv(env, 'SUMMARY_PATH', DEFAULT_SUMMARY_PATH))
  const notifyOn = readEnv(env, 'NOTIFY_ON', 'always').toLowerCase()
  const dryRun = readEnv(env, 'DRY_RUN') === '1' || readEnv(env, 'DRY_RUN').toLowerCase() === 'true'

  const context = readContext(env)
  const stats = collectStats(readJestSummary(summaryPath))
  const status = resolveStatus(
    readEnv(env, 'TEST_OUTCOME'),
    readEnv(env, 'QUALITY_OUTCOME'),
    readEnv(env, 'DEPLOY_OUTCOME'),
    readEnv(env, 'TEST_JOB_STATUS')
  )
  const pagesUrl = readEnv(env, 'PAGES_URL')
  const qualityOutcome = readEnv(env, 'QUALITY_OUTCOME')
  const message = buildMessage({ context, stats, status, qualityOutcome, pagesUrl })

  if (dryRun) {
    logger.log('[dry-run] Уведомление в Telegram не отправляется. Текст сообщения:\n')
    logger.log(message)
    logger.log(`\n[dry-run] HTML-отчёт: ${reportPath} (${existsSync(reportPath) ? 'найден' : 'не найден'})`)
    writeStepSummary(env, buildStepSummary({ context, stats, status, qualityOutcome, pagesUrl }))
    return { skipped: false, dryRun: true, message, documentSent: false }
  }

  if (!token || !chatId) {
    logger.warn('::notice::TELEGRAM_BOT_TOKEN или TELEGRAM_CHAT_ID не заданы — уведомление в Telegram пропущено')
    return { skipped: true, reason: 'missing-credentials' }
  }

  if (notifyOn === 'failure' && status.key === 'success') {
    logger.log('::notice::CI пройден, NOTIFY_ON=failure — уведомление не отправляется')
    return { skipped: true, reason: 'notify-on-failure' }
  }

  logger.log(`Отправляю уведомление в Telegram (chat_id=${chatId})`)

  const basePayload = {
    chat_id: chatId,
    ...(threadId ? { message_thread_id: toThreadId(threadId) } : {}),
  }

  await requestWithRetry(
    () =>
      telegramRequest({
        apiBase,
        token,
        method: 'sendMessage',
        payload: JSON.stringify({
          ...basePayload,
          text: message,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        }),
        // Без явного content-type fetch отправляет text/plain, и Bot API
        // не разбирает JSON — отвечает «message text is empty».
        headers: { 'content-type': 'application/json' },
        fetchImpl,
      }),
    { logger }
  )

  let documentSent = false
  let documentError = ''

  if (!existsSync(reportPath)) {
    documentError = `HTML-отчёт не найден: ${reportPath}`
    logger.warn(`::warning::${documentError}`)
  } else {
    const size = statSync(reportPath).size
    if (size > MAX_UPLOAD_BYTES) {
      documentError = `HTML-отчёт больше 50 МБ (${size} байт) — отправляю только сообщение`
      logger.warn(`::warning::${documentError}`)
    } else {
      try {
        const form = new FormData()
        form.append('chat_id', String(basePayload.chat_id))
        if (basePayload.message_thread_id !== undefined) {
          form.append('message_thread_id', String(basePayload.message_thread_id))
        }
        form.append('document', new Blob([readFileSync(reportPath)], { type: 'text/html' }), basename(reportPath))
        form.append(
          'caption',
          shorten(`<b>HTML-отчёт</b> · ${context.repo} · CI #${context.runNumber}`, MAX_CAPTION_LENGTH)
        )
        form.append('parse_mode', 'HTML')

        await requestWithRetry(
          () => telegramRequest({ apiBase, token, method: 'sendDocument', payload: form, fetchImpl }),
          { logger }
        )
        documentSent = true
      } catch (error) {
        documentError = describeError(error)
        logger.warn(`::warning::Не удалось отправить HTML-отчёт: ${documentError}`)
      }
    }
  }

  writeStepSummary(env, buildStepSummary({ context, stats, status, qualityOutcome, pagesUrl }))
  logger.log(`Уведомление отправлено${documentSent ? ' вместе с HTML-отчётом' : ''}`)

  return { skipped: false, message, documentSent, documentError }
}

// Запуск из CLI: node scripts/telegram-notify.mjs
const entryPoint = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : ''
if (entryPoint && entryPoint === import.meta.url) {
  notify().catch((error) => {
    console.error(`::error::${describeError(error)}`)
    process.exitCode = 1
  })
}
