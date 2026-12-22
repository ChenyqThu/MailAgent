/** 换起始端口（UIB_PORT）就能和别的工作树同时跑；临时目录由 backend/env.py 跟着换。 */
export const API_PORT = Number(process.env.UIB_PORT ?? 47871)
export const WEB_PORT = API_PORT + 1
export const APP_URL = `http://127.0.0.1:${WEB_PORT}/app/`
/** backend/env.py 的 NOW 再加一分钟，让刚造出的数据都落在「过去」。 */
export const NOW_MS = (1773855000 + 60) * 1000
export const TIMEZONE = 'America/Los_Angeles'
