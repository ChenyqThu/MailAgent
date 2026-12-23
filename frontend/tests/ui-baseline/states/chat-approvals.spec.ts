// 进行中的一轮停在审批处：每种卡一张。
import { CARDS, ask, openSession, send, turn, withCardFacts, withReplies } from '../lib/chat'
import { test } from '../lib/test'

for (const card of CARDS) {
  test(card.name, async ({ app }) => {
    await withCardFacts(app.page)
    await withReplies(app.page, [turn(ask(card))])
    await openSession(app)
    await send(app)
    await app.capture(card.name)
  })
}
