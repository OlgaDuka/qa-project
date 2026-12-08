import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { notify } from './telegram-notify.mjs'

const silentLogger = { log() {}, warn() {}, error() {} }

/** Создаёт временный каталог с HTML-отчётом и JSON-сводкой Jest. */
function createFixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'qa-telegram-notify-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))

  const reportPath = join(directory, 'jest-html-report.html')
  writeFileSync(reportPath, '<html lang="ru"><body>отчёт</body></html>', 'utf8')

  const summaryPath = join(directory, 'jest-results.json')
  writeFileSync(
    summaryPath,
    JSON.stringify({
      numTotalTests: 3,
      numPassedTests: 1,
      numFailedTests: 2,
      numPendingTests: 0,
      startTime: 1000,
      testResults: [
        {
          name: 'specs/demo.spec.ts',
          startTime: 1000,
          endTime: 4500,
          assertionResults: [
            { status: 'failed', fullName: 'API <auth> падает' },
            { status: 'passed', fullName: 'успешный тест' },
          ],
        },
        {
          name: 'specs/other.spec.ts',
          startTime: 1000,
          endTime: 3000,
          assertionResults: [{ status: 'failed', fullName: 'другой тест' }],
        },
      ],
    }),
    'utf8'
  )

  return { directory, reportPath, summaryPath }
}

/** Базовое окружение успешного запуска. */
function baseEnv({ reportPath, summaryPath, stepSummary }) {
  return {
    TELEGRAM_BOT_TOKEN: '123456:test-token',
    TELEGRAM_CHAT_ID: '-1001234567890',
    REPORT_PATH: reportPath,
    SUMMARY_PATH: summaryPath,
    GITHUB_STEP_SUMMARY: stepSummary,
    GITHUB_REPOSITORY: 'OlgaDuka/qa-project',
    GITHUB_RUN_NUMBER: '7',
    GITHUB_RUN_ID: '1000',
    GITHUB_REF_NAME: 'cicd1',
    GITHUB_SHA: 'abcdef1234567890',
    GITHUB_ACTOR: 'OlgaDuka',
    COMMIT_MESSAGE: 'homework <script>alert(1)</script>',
    TEST_OUTCOME: 'failure',
    QUALITY_OUTCOME: 'success',
    PAGES_URL: 'https://olgaduka.github.io/qa-project/',
  }
}

test('отправляет сообщение и HTML-отчёт документом', async (t) => {
  const { directory, reportPath, summaryPath } = createFixture(t)
  const stepSummary = join(directory, 'step-summary.md')
  const calls = []

  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    return new Response(JSON.stringify({ ok: true, result: { message_id: calls.length } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }

  const result = await notify({
    env: baseEnv({ reportPath, summaryPath, stepSummary }),
    fetchImpl,
    logger: silentLogger,
  })

  assert.equal(result.skipped, false)
  assert.equal(result.documentSent, true)
  assert.equal(calls.length, 2)

  assert.match(calls[0].url, /\/bot123456:test-token\/sendMessage$/)
  assert.equal(calls[0].init.headers['content-type'], 'application/json')
  const payload = JSON.parse(calls[0].init.body)
  assert.equal(payload.chat_id, '-1001234567890')
  assert.match(payload.text, /Тесты упали/)
  assert.match(payload.text, /Тесты: 3 · ✅ 1 · ❌ 2 · ⏭ 0/)
  assert.match(payload.text, /API &lt;auth&gt; падает/)
  assert.match(payload.text, /homework &lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.match(payload.text, /HTML-отчёт/)
  assert.match(payload.text, /https:\/\/olgaduka\.github\.io\/qa-project\//)

  assert.match(calls[1].url, /\/bot123456:test-token\/sendDocument$/)
  const form = calls[1].init.body
  assert.equal(form.get('chat_id'), '-1001234567890')
  const document = form.get('document')
  assert.equal(document.name, 'jest-html-report.html')
  assert.equal(await document.text(), '<html lang="ru"><body>отчёт</body></html>')
  assert.match(form.get('caption'), /HTML-отчёт/)

  const savedSummary = readFileSync(stepSummary, 'utf8')
  assert.match(savedSummary, /## CI OlgaDuka\/qa-project #7/)
  assert.match(savedSummary, /Упавшие тесты/)
})

test('пропускает уведомление без токена и chat_id', async (t) => {
  const { reportPath, summaryPath } = createFixture(t)
  const result = await notify({
    env: {
      REPORT_PATH: reportPath,
      SUMMARY_PATH: summaryPath,
      TEST_OUTCOME: 'success',
      QUALITY_OUTCOME: 'success',
    },
    fetchImpl: () => {
      throw new Error('Telegram не должен вызываться без секретов')
    },
    logger: silentLogger,
  })

  assert.deepEqual(result, { skipped: true, reason: 'missing-credentials' })
})

test('уважает NOTIFY_ON=failure при успешном CI', async (t) => {
  const { reportPath, summaryPath } = createFixture(t)
  const env = baseEnv({ reportPath, summaryPath, stepSummary: '' })
  env.TEST_OUTCOME = 'success'
  env.QUALITY_OUTCOME = 'success'
  env.NOTIFY_ON = 'failure'

  const result = await notify({
    env,
    fetchImpl: () => {
      throw new Error('При успешном CI уведомление отправляться не должно')
    },
    logger: silentLogger,
  })

  assert.deepEqual(result, { skipped: true, reason: 'notify-on-failure' })
})
