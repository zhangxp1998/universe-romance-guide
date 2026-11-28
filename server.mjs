#!/usr/bin/env node
import http from 'node:http'
import { fork } from 'node:child_process'
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const shimRoot = path.resolve(process.env.HEYHA_SHIM_ROOT || path.join(here, '../wx-browser-shim'))
const packageDir = path.resolve(process.env.HEYHA_PACKAGE || path.join(os.homedir(), 'heyha-universe/package'))
const stateFile = path.resolve(process.env.HEYHA_STATE_FILE || path.join(os.homedir(), 'heyha-universe/state/rooms.json'))
const port = Number(process.env.PORT || 8000)
const host = process.env.HOST || '0.0.0.0'
const rooms = new Map()
const clients = new Map()
const createTimes = new Map()
let saveQueue = Promise.resolve()
const sceneTypes = new Set(['prologue', 'rescueQuiz', 'datingOpen', 'trashWheelOpen', 'timeGateOpen', 'farewellLetterOpen', 'posterOpen', 'act2Chat', 'clue', 'next', 'rescueQuizResult'])

function publicRoom(room) {
  return { roomId: room.id, progress: room.progress, members: Object.keys(room.members).sort(), createdAt: room.createdAt }
}
function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}
function authEqual(actual, expected) {
  if (!actual || !expected) return false
  const a = Buffer.from(String(actual)), b = Buffer.from(String(expected))
  return a.length === b.length && timingSafeEqual(a, b)
}
function isHost(req, room) { return authEqual(req.headers['x-heyha-host'], room.hostKey) }
function playerRole(req, room) {
  const token = req.headers['x-heyha-player']
  return Object.keys(room.members).find(role => authEqual(token, room.members[role].key)) || ''
}
async function bodyJson(req) {
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > 1024 * 1024) throw new Error('request too large')
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  if (!raw) return {}
  if (String(req.headers['content-type'] || '').includes('x-www-form-urlencoded')) return Object.fromEntries(new URLSearchParams(raw))
  return JSON.parse(raw)
}
async function persist() {
  saveQueue = saveQueue.catch(() => {}).then(async () => {
    await fs.mkdir(path.dirname(stateFile), { recursive: true, mode: 0o700 })
    const tmp = stateFile + '.tmp'
    await fs.writeFile(tmp, JSON.stringify([...rooms.values()]), { mode: 0o600 })
    await fs.rename(tmp, stateFile)
  })
  return saveQueue
}
function eventData(payload, seq = 0) {
  return `${seq ? `id: ${seq}\n` : ''}data: ${JSON.stringify(payload)}\n\n`
}
function broadcast(roomId, payload, seq = 0) {
  const data = eventData(payload, seq)
  for (const client of clients.get(roomId) || []) {
    try { client.write(data) } catch { clients.get(roomId)?.delete(client) }
  }
}
function sequenceMessage(room, message, at) {
  const seq = room.eventSeq = (Number(room.eventSeq) || 0) + 1
  const event = { seq, message, at }
  if (sceneTypes.has(message.type)) {
    const target = String(message.targetJueseid || '').trim()
    room.scenes ||= {}
    room.scenes[target || '*'] = event
  }
  return event
}
function latestScene(room, role) {
  const global = room.scenes?.['*']
  const targeted = role ? room.scenes?.[role] : null
  return targeted && (!global || targeted.seq > global.seq) ? targeted : global
}
function roomFromParams(params) {
  return rooms.get(String(params.roomId || params.room_id || params.room || params.fangjian || '').trim())
}
function canCreate(ip) {
  const now = Date.now(), recent = (createTimes.get(ip) || []).filter(time => now - time < 60 * 60 * 1000)
  if (recent.length >= 10) return false
  recent.push(now)
  createTimes.set(ip, recent)
  return true
}
async function roomApi(req, res, url) {
  if (url.pathname === '/api/rooms' && req.method === 'POST') {
    if (!canCreate(req.socket.remoteAddress || 'unknown')) return sendJson(res, 429, { error: '创建太频繁，请稍后再试' })
    let id
    do { id = String(randomInt(100000, 1000000)) } while (rooms.has(id))
    const room = { id, hostKey: randomBytes(24).toString('hex'), members: {}, progress: '', answers: {}, createdAt: Date.now(), updatedAt: Date.now() }
    rooms.set(id, room)
    await persist()
    return sendJson(res, 201, { roomId: id, hostKey: room.hostKey })
  }
  const match = url.pathname.match(/^\/api\/rooms\/(\d{6})(?:\/(join|events|publish))?$/)
  if (!match) return sendJson(res, 404, { error: '接口不存在' })
  const room = rooms.get(match[1])
  if (!room) return sendJson(res, 404, { error: '未找到该房间' })
  const action = match[2] || ''
  if (!action && req.method === 'GET') return sendJson(res, 200, publicRoom(room))
  if (action === 'join' && req.method === 'POST') {
    const data = await bodyJson(req), role = String(data.jueseid || '')
    if (!/^[1-6]$/.test(role)) return sendJson(res, 400, { error: '请选择有效角色' })
    if (room.members[role]) return sendJson(res, 409, { error: '该角色已有玩家，请选择其他角色' })
    const playerKey = randomBytes(24).toString('hex')
    room.members[role] = { key: playerKey, joinedAt: Date.now() }
    room.updatedAt = Date.now()
    await persist()
    broadcast(room.id, { kind: 'member', jueseid: role })
    return sendJson(res, 200, { roomId: room.id, jueseid: role, playerKey })
  }
  if (action === 'events' && req.method === 'GET') {
    const role = /^[1-6]$/.test(url.searchParams.get('role') || '') ? url.searchParams.get('role') : ''
    const after = Math.max(0, Number(url.searchParams.get('after')) || 0, Number(req.headers['last-event-id']) || 0)
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' })
    res.write('retry: 2000\n\n')
    res.write(eventData({ kind: 'progress', progress: room.progress }))
    for (const clue of room.clues || []) {
      res.write(eventData({ kind: 'message', message: clue.message, at: clue.at }))
    }
    const scene = url.searchParams.get('client') === 'player' ? latestScene(room, role) : null
    if (scene && scene.seq > after) {
      res.write(eventData({ kind: 'message', message: scene.message, at: scene.at, seq: scene.seq }, scene.seq))
    }
    if (!clients.has(room.id)) clients.set(room.id, new Set())
    clients.get(room.id).add(res)
    const heartbeat = setInterval(() => { try { res.write(': ping\n\n') } catch {} }, 15000)
    res.on('close', () => { clearInterval(heartbeat); clients.get(room.id)?.delete(res) })
    return
  }
  if (action === 'publish' && req.method === 'POST') {
    const data = await bodyJson(req)
    let message
    try { message = typeof data.message === 'string' ? JSON.parse(data.message) : data.message } catch {}
    if (!message || typeof message !== 'object' || !message.type) return sendJson(res, 400, { error: '无效消息' })
    const role = playerRole(req, room)
    const playerTypes = new Set(['playerEnter', 'rescueQuizAnswer', 'trashGift', 'trashPrizeAnnounce'])
    if (!isHost(req, room) && !(role && playerTypes.has(message.type))) return sendJson(res, 403, { error: '无权发送此消息' })
    if (role && !isHost(req, room)) {
      for (const field of ['jueseid', 'fromJueseid']) if (message[field] && String(message[field]) !== role) return sendJson(res, 403, { error: '角色不匹配' })
    }
    const at = Date.now()
    let changed = false
    if (message.type === 'infoRecommend' && isHost(req, room) && message.entries && typeof message.entries === 'object') {
      const stage = Object.values(message.entries).some(entry => String(entry?.key || '').startsWith('clue2_role_')) ? 2 : 1
      room.clues = [...(room.clues || []).filter(clue => clue.stage !== stage), { stage, message, at }]
      changed = true
    }
    if (message.type === 'rescueQuizAnswer' && role) {
      room.answers[role] = { answer: message.answer, quizToken: message.quizToken, questionIndex: message.questionIndex }
      changed = true
    }
    const event = message.type === 'playerEnter' || message.type === 'infoRecommend' ? null : sequenceMessage(room, message, at)
    if (event) changed = true
    if (changed) { room.updatedAt = at; await persist() }
    broadcast(room.id, { kind: 'message', message, at, ...(event ? { seq: event.seq } : {}) }, event?.seq)
    return sendJson(res, 200, { ok: true })
  }
  return sendJson(res, 405, { error: '请求方法不支持' })
}
async function shopApi(req, res, url) {
  const name = url.pathname.match(/^\/addons\/shop\/api\.common\/([^/]+)$/)?.[1]
  if (!name) return sendJson(res, 200, { code: 0, msg: '独立版未提供商店账号功能' })
  const params = { ...Object.fromEntries(url.searchParams) }
  if (req.method === 'POST') Object.assign(params, await bodyJson(req))
  const room = roomFromParams(params)
  if (name === 'init') return sendJson(res, 200, { code: 1, data: {} })
  if (name === 'chafang') return sendJson(res, 200, room ? { code: 1, data: publicRoom(room) } : { code: 0, msg: '房间不存在' })
  if (name === 'getrenshu') return sendJson(res, 200, { code: 1, data: 0 })
  if (name === 'getchengyuan') return sendJson(res, 200, { code: room ? 1 : 0, data: room ? Object.keys(room.members).sort().join('') : '' })
  if (name === 'genjindu') return sendJson(res, 200, { code: room ? 1 : 0, data: { jindu: room?.progress || '' } })
  if (name === 'huoqudaan') return sendJson(res, 200, { code: room ? 1 : 0, data: room?.answers || {} })
  if (name === 'gethaibao') return sendJson(res, 200, { code: 1, data: { image: 'https://qiniuyun.szzst.xyz/%E7%AC%AC%E5%9B%9B%E5%B9%95-%E6%97%B6%E9%97%B4%E5%AE%87%E5%AE%99.png' } })
  if (name === 'gaijindu' || name === 'gaijue' || name === 'qingchuangdaan') {
    if (!room) return sendJson(res, 200, { code: 0, msg: '房间不存在' })
    if (!isHost(req, room)) return sendJson(res, 403, { code: 0, msg: '仅主持人可操作' })
    if (name === 'gaijindu') {
      room.progress = String(params.jindu || '').slice(0, 500)
      broadcast(room.id, { kind: 'progress', progress: room.progress })
    } else if (name === 'gaijue') {
      const role = String(params.jueseid || '')
      if (room.members[role]) {
        broadcast(room.id, { kind: 'message', message: { type: 'playerKick', playerKey: room.members[role].key, roomId: room.id, targetJueseid: role } })
        delete room.members[role]
      }
    } else room.answers = {}
    room.updatedAt = Date.now()
    await persist()
    return sendJson(res, 200, { code: 1, data: {} })
  }
  if (name === 'tijiaodaan') {
    if (!room) return sendJson(res, 200, { code: 0, msg: '房间不存在' })
    const role = playerRole(req, room)
    if (!role || role !== String(params.jueseid || '')) return sendJson(res, 403, { code: 0, msg: '角色不匹配' })
    room.answers[role] = { answer: String(params.answer || ''), quizToken: String(params.quizToken || ''), questionIndex: Number(params.questionIndex || 0) }
    await persist()
    return sendJson(res, 200, { code: 1, data: {} })
  }
  return sendJson(res, 200, { code: 0, msg: '该商店功能未接入独立剧本' })
}
async function staticFile(res, file, type) {
  const data = await fs.readFile(path.join(here, 'public', file))
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' })
  res.end(data)
}

await fs.access(path.join(packageDir, 'app.json'))
await fs.access(path.join(shimRoot, 'server.mjs'))
let appid = process.env.HEYHA_APPID || ''
if (!appid) {
  try { appid = JSON.parse(await fs.readFile(path.join(packageDir, '.wxshim-catalog-release.json'), 'utf8')).appid || '' }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}
if (!/^wx[0-9a-f]{16}$/.test(appid)) throw new Error('Set HEYHA_APPID or provide package metadata with an appid')
try {
  const saved = JSON.parse(await fs.readFile(stateFile, 'utf8'))
  let migrated = false
  for (const room of saved) if (room?.id && room?.hostKey) {
    room.clues = Array.isArray(room.clues) ? room.clues : []
    if ('events' in room) { delete room.events; migrated = true }
    room.eventSeq = Number(room.eventSeq) || 0
    room.scenes ||= {}
    rooms.set(room.id, room)
  }
  if (migrated) await persist()
} catch (error) { if (error.code !== 'ENOENT') throw error }

const child = fork(path.join(shimRoot, 'server.mjs'), [packageDir, '--appid', appid, '--host', '127.0.0.1', '--port', '0', '--no-prefetch-subpackage-urls'], {
  cwd: shimRoot, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], execArgv: [],
})
for (const stream of [child.stdout, child.stderr]) stream.on('data', data => process.stdout.write('[shim] ' + data))
const childPort = await new Promise((resolve, reject) => {
  const timeout = setTimeout(() => reject(new Error('shim startup timeout')), 30000)
  child.on('message', message => {
    if (message?.type !== 'wxshim-ready') return
    clearTimeout(timeout)
    resolve(message.port)
  })
  child.once('exit', code => reject(new Error('shim exited with ' + code)))
})

function forward(req, res, pathname = req.url, injectBridge = false) {
  const upstream = http.request({ hostname: '127.0.0.1', port: childPort, path: pathname, method: req.method, headers: req.headers }, response => {
    if (!injectBridge) { res.writeHead(response.statusCode, response.headers); response.pipe(res); return }
    const chunks = []
    response.on('data', data => chunks.push(data))
    response.on('end', () => {
      const html = Buffer.concat(chunks).toString('utf8').replace('<script src="shim/boot.js"></script>', '<script src="/bridge.js"></script>\n  <script src="shim/boot.js"></script>')
      res.writeHead(response.statusCode, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(html)
    })
  })
  upstream.on('error', error => sendJson(res, 502, { error: error.message }))
  req.pipe(upstream)
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  try {
    if (url.pathname === '/healthz') return sendJson(res, 200, { ok: true, rooms: rooms.size })
    if (url.pathname === '/') return await staticFile(res, 'home.html', 'text/html; charset=utf-8')
    if (url.pathname === '/bridge.js') return await staticFile(res, 'bridge.js', 'text/javascript; charset=utf-8')
    if (url.pathname.startsWith('/api/rooms')) return await roomApi(req, res, url)
    if (url.pathname.startsWith('/addons/shop/')) return await shopApi(req, res, url)
    if (url.pathname.startsWith('/__wxp/')) {
      let upstream
      try { upstream = new URL(Buffer.from(url.pathname.slice('/__wxp/'.length), 'base64url').toString('utf8')) } catch {}
      if (upstream?.hostname === 'laixir.xiaobode.site') return await shopApi(req, res, upstream)
    }
    if (url.pathname === '/app') return forward(req, res, '/' + url.search, true)
    return forward(req, res)
  } catch (error) {
    console.error('[heyha]', error)
    if (!res.headersSent) sendJson(res, 500, { error: '服务内部错误' })
    else res.destroy()
  }
})
server.keepAliveTimeout = 65000
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve) })
console.log(`Universe Romance app listening on http://${host}:${port}/`)

let stopping = false
const stop = () => { stopping = true; server.closeAllConnections(); server.close(); child.kill() }
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
child.once('exit', () => { server.closeAllConnections(); server.close(); process.exit(stopping ? 0 : 1) })
