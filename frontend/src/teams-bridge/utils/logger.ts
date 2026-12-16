/**
 * Structured logger for the Teams Bridge with automatic secret redaction.
 * Ensures skypetoken, Bearer JWTs, refresh_tokens, cookies, and local API tokens
 * never appear in stdout/stderr or rotated log files.
 */

export type LogLevel = 'error' | 'warn' | 'info' | 'debug'

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3
}

function getConfiguredLevel(): LogLevel {
  const env = process.env.LOG_LEVEL?.toLowerCase() as LogLevel | undefined
  if (env && env in LEVEL_PRIORITY) return env
  return 'info'
}

let currentLevel: LogLevel = getConfiguredLevel()

export function setLogLevel(level: LogLevel): void {
  currentLevel = level
}

function shouldLog(level: LogLevel): boolean {
  return LEVEL_PRIORITY[level] <= LEVEL_PRIORITY[currentLevel]
}

export function redactSecrets(input: string): string {
  if (!input) return input
  return input
    // JWTs (header.payload.sig)
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, '[REDACTED_JWT]')
    // Bearer / skype_token headers
    .replace(/\b(Bearer|skype_token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [REDACTED]')
    // skypetoken=... or Bearer%3D...
    .replace(/\b(skypetoken(?:_asm)?)\s*=\s*[^;\s,'"&]+/gi, '$1=[REDACTED]')
    .replace(/\bBearer(?:%3D|=)[^;\s,'"&]+/gi, 'Bearer=[REDACTED]')
    // X-MailAgent-Local-Token
    .replace(/\b(X-MailAgent-Local-Token)\s*[:=]\s*[^\s,'"]+/gi, '$1=[REDACTED]')
    // Cookie / Set-Cookie values
    .replace(/\b(Cookie|Set-Cookie)\s*:\s*[^\r\n]+/gi, '$1: [REDACTED]')
    // JSON secret fields
    .replace(
      /"(access_token|refresh_token|id_token|skypeToken|skypetoken|authToken|masterKeyHex|localApiToken|secret)"\s*:\s*"[^"]*"/gi,
      '"$1":"[REDACTED]"'
    )
}

function formatLine(level: LogLevel, context: string, message: string): string {
  const safe = redactSecrets(message)
  return `${new Date().toISOString()} [${level.toUpperCase()}] [${context}] ${safe}`
}

export function error(context: string, message: string): void {
  if (shouldLog('error')) {
    console.error(formatLine('error', context, message))
  }
}

export function warn(context: string, message: string): void {
  if (shouldLog('warn')) {
    console.warn(formatLine('warn', context, message))
  }
}

export function info(context: string, message: string): void {
  if (shouldLog('info')) {
    console.log(formatLine('info', context, message))
  }
}

export function debug(context: string, message: string): void {
  if (shouldLog('debug')) {
    console.log(formatLine('debug', context, message))
  }
}
