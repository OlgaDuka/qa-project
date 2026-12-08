import dotenv from 'dotenv'

// quiet: true убирает служебную строку dotenv «injected env (...) from .env»,
// которую Jest иначе показывает как console.error в HTML-отчёте.
dotenv.config({ quiet: true })

/**
 * Настройки, получаемые из переменных окружения (файл .env)
 */
export interface AppConfig {
  /** Базовый URL тестируемого API */
  baseUrl: string
  /** Имя пользователя по умолчанию */
  userName: string
  /** Пароль пользователя по умолчанию */
  current_password: string
  /** Заведомо невалидный пароль для негативных тестов (может быть не задан) */
  invalid_password?: string
}

const config: AppConfig = {
  baseUrl: process.env.BASE_URL ?? '',
  userName: process.env.USERNAME ?? '',
  current_password: process.env.PASSWORD ?? '',
  // Значение по умолчанию нужно, чтобы негативные тесты работали и без .env:
  // с пустым паролем API отвечает 1200 «UserName and Password required».
  invalid_password: process.env.INVALID_PASSWORD ?? '12345678',
}

export default config
