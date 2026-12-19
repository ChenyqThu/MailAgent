// 离线自测：假 WebSocket + 假 fetch，不连接微软。运行：node --test
import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'
import { gzipSync } from 'node:zlib'

import { TrouterClient, conversationKind, isTrouterHost, parseFrame, summarizeNotification } from './trouter-client.mjs'

const SECRET = 'SECRET-TOKEN'
const CONVERSATION = '19:aaaa_bbbb@unq.gbl.spaces'
const BODY_TEXT = '机密正文'
const SENDER = '张三'

class FakeSocket extends EventTarget {
  static all = []
  constructor(url) {
    super()
    Object.assign(this, { url, readyState: 1, sent: [] })
    FakeSocket.all.push(this)
  }
  send(text) {
    this.sent.push(text)
  }
  close() {
    this.readyState = 3
  }
  async receive(text) {
    this.dispatchEvent(new MessageEvent('message', { data: text }))
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
  }
}

let events, requests, status, client

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_800_000_000_000 })
  FakeSocket.all = []
  events = []
  requests = []
  status = 202
  client = new TrouterClient({
    token: SECRET,
    onEvent: (event) => events.push(event),
    WebSocketImpl: FakeSocket,
    fetchImpl: async (url, init) => {
      requests.push({ url, method: init.method, body: init.body && JSON.parse(init.body) })
      return { status }
    }
  })
})

afterEach(async () => {
  await client.stop()
  mock.timers.reset()
})

const names = () => events.map((event) => event.event)

async function goReady() {
  client.connect()
  const socket = FakeSocket.all.at(-1)
  await socket.receive('1::')
  await socket.receive(
    `5:1::${JSON.stringify({ name: 'trouter.connected', args: [{ surl: 'https://x.trouter.teams.microsoft.com/v4/f/abc/', ttl: '597348' }] })}`
  )
  return socket
}

function pushFrame(resource, { gzip = false, resourceType = 'NewMessage' } = {}) {
  const body = JSON.stringify({ type: 'EventMessage', resourceType, resource })
  return `3:::${JSON.stringify({
    id: 7,
    method: 'POST',
    url: '/v4/f/abc/messaging',
    headers: { 'MS-CV': 'cv.1', ...(gzip ? { 'x-microsoft-skype-content-encoding': 'gzip' } : {}) },
    body: gzip ? gzipSync(body).toString('base64') : body
  })}`
}

const message = {
  id: '1799999998500',
  messagetype: 'RichText/Html',
  content: BODY_TEXT,
  imdisplayname: SENDER,
  originalarrivaltime: new Date(1_799_999_998_500).toISOString(),
  conversationLink: `https://x/v1/users/ME/conversations/${encodeURIComponent(CONVERSATION)}`
}

test('只放行微软 Trouter 主机', () => {
  assert.ok(isTrouterHost('go.trouter.teams.microsoft.com'))
  for (const host of ['evil.com', 'go.trouter.teams.microsoft.com.evil.com', 'a@go.trouter.teams.microsoft.com', 'trouter.teams.microsoft.com']) {
    assert.equal(isTrouterHost(host), false, host)
  }
})

test('帧解析与会话类型', () => {
  assert.deepEqual(parseFrame('5:3+::{"a":"b:c"}'), { kind: '5', id: '3+', data: '{"a":"b:c"}' })
  assert.equal(parseFrame('垃圾'), null)
  assert.equal(conversationKind(CONVERSATION), 'oneOnOne')
  assert.equal(conversationKind('48:notes'), 'notes')
})

test('握手：认证、只注册聊天接收、默认上报不活跃', async () => {
  const socket = await goReady()
  assert.match(socket.sent[0], /user\.authenticate/)
  assert.deepEqual(requests.map((r) => r.method), ['POST'])
  assert.equal(requests[0].body.clientDescription.appId, 'TeamsCDLWebWorker')
  assert.equal(requests[0].body.transports.TROUTER[0].ttl, 3600)
  assert.ok(names().includes('ready'))
  assert.ok(socket.sent.some((text) => text.includes('"state":"inactive"')))
  assert.ok(!socket.sent.some((text) => text.includes('"state":"active"')))
})

for (const gzip of [false, true]) {
  test(`新消息：给出会话、延迟，并应答（gzip=${gzip}）`, async () => {
    const socket = await goReady()
    await socket.receive(pushFrame(message, { gzip }))
    const event = events.findLast((item) => item.event === 'notification')
    assert.equal(event.eventKind, 'new_message')
    assert.equal(event.conversationKind, 'oneOnOne')
    assert.equal(event.messageId, message.id)
    assert.equal(event.rawLatencyMs, 1500)
    const reply = JSON.parse(socket.sent.at(-1).slice('3:::'.length))
    assert.equal(reply.id, 7)
    assert.equal(reply.status, 200)
  })
}

test('日志里没有令牌、正文、发送人和会话原始 ID', async () => {
  const socket = await goReady()
  await socket.receive(pushFrame(message))
  await socket.receive(pushFrame({ ...message, messagetype: 'Control/Typing' }))
  await client.stop()
  const text = JSON.stringify(events)
  for (const secret of [SECRET, BODY_TEXT, SENDER, CONVERSATION, 'aaaa_bbbb', 'v4/f/abc']) {
    assert.ok(!text.includes(secret), secret)
  }
})

test('坏数据不抛错', () => {
  for (const body of [undefined, 'not json', '{"cp":"***"}', '{"resource":null,"resourceType":"NewMessage"}']) {
    assert.doesNotThrow(() => summarizeNotification({ id: 1, url: '/v4/f/abc/messaging', body }, 0))
  }
})

test('丢失提示：记录类别并确认', async () => {
  const socket = await goReady()
  await socket.receive(
    `5:2::${JSON.stringify({ name: 'trouter.message_loss', args: [{ droppedIndicators: [{ tag: 'messaging', etag: 'e' }] }] })}`
  )
  assert.deepEqual(events.findLast((item) => item.event === 'message_loss').tags, ['messaging'])
  assert.ok(socket.sent.some((text) => text.includes('trouter.processed_message_loss')))
})

test('断线后退避重连，端点 ID 不变', async () => {
  const socket = await goReady()
  socket.dispatchEvent(Object.assign(new Event('close'), { code: 1006 }))
  assert.equal(FakeSocket.all.length, 1)
  mock.timers.tick(2000)
  assert.equal(FakeSocket.all.length, 2)
  const epid = (item) => new URL(item.url).searchParams.get('epid')
  assert.equal(epid(FakeSocket.all[0]), epid(FakeSocket.all[1]))
})

test('100 秒没有任何数据就判定断线', async () => {
  await goReady()
  mock.timers.tick(90_000)
  assert.ok(!names().includes('disconnected'))
  mock.timers.tick(30_000)
  assert.equal(events.findLast((item) => item.event === 'disconnected').reason, 'silent_too_long')
})

test('注册失败：断开重试，不算就绪', async () => {
  status = 403
  await goReady()
  assert.ok(!names().includes('ready'))
  assert.equal(events.findLast((item) => item.event === 'disconnected').reason, 'register_failed')
})

test('停止：先注销端点再断开，之后不再重连', async () => {
  const socket = await goReady()
  await client.stop()
  assert.equal(requests.at(-1).method, 'DELETE')
  assert.ok(requests.at(-1).url.endsWith(client.endpointId))
  assert.equal(socket.readyState, 3)
  mock.timers.tick(600_000)
  assert.equal(FakeSocket.all.length, 1)
})
