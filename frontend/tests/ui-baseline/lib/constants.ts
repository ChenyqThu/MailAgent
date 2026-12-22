export const API_PORT = 47871
export const WEB_PORT = 47872
export const APP_URL = `http://127.0.0.1:${WEB_PORT}/app/`
/** backend/env.py 的 NOW 再加一分钟，让刚造出的数据都落在「过去」。 */
export const NOW_MS = (1773855000 + 60) * 1000
export const TIMEZONE = 'America/Los_Angeles'
