import type { BridgeError } from '../types/errors'
import { ok, type Result } from '../types/result'
import { CHATSVC_API, getSkypeAuthHeaders } from '../utils/api-config'
import { requireMessageAuthWithConfig } from '../utils/auth-guards'
import { httpRequest } from '../utils/http'

async function setReaction(
  conversationId: string,
  messageId: string,
  emojiKey: string,
  method: 'PUT' | 'DELETE'
): Promise<Result<{ conversationId: string; messageId: string; emoji: string }, BridgeError>> {
  const authResult = requireMessageAuthWithConfig()
  if (!authResult.ok) return authResult
  const { auth, region, baseUrl } = authResult.value
  const url = CHATSVC_API.messageEmotions(region, conversationId, messageId, baseUrl)
  const emotions: { key: string; value?: number } = { key: emojiKey }
  if (method === 'PUT') emotions.value = Date.now()
  const response = await httpRequest(url, {
    method,
    priority: 'P0_INTERACTIVE',
    headers: getSkypeAuthHeaders(auth.skypeToken, auth.authToken, baseUrl),
    body: JSON.stringify({ emotions })
  })
  if (!response.ok) return response
  return ok({ conversationId, messageId, emoji: emojiKey })
}

export function addReaction(
  conversationId: string,
  messageId: string,
  emojiKey: string
): Promise<Result<{ conversationId: string; messageId: string; emoji: string }, BridgeError>> {
  return setReaction(conversationId, messageId, emojiKey, 'PUT')
}

export function removeReaction(
  conversationId: string,
  messageId: string,
  emojiKey: string
): Promise<Result<{ conversationId: string; messageId: string; emoji: string }, BridgeError>> {
  return setReaction(conversationId, messageId, emojiKey, 'DELETE')
}
