const ROLE_NAMES = { 1: '露比', 2: '莫斯', 3: '林寻', 4: '黎雾', 5: '月', 6: '孤星' }

Page({
  data: {
    roomId: '', jueseid: '', roleName: '', progress: '等待主持人开始',
    status: '正在连接房间…', clue: '', clues: [], connected: false,
  },
  onLoad(options) {
    const roomId = String(options.roomId || '')
    const jueseid = String(options.jueseid || '')
    this.setData({ roomId, jueseid, roleName: ROLE_NAMES[jueseid] || '玩家' })
    if (!roomId) return this.setData({ status: '缺少房间号' })
    this.refreshRoom()
    const playerKey = sessionStorage.getItem('heyha:playerKey') || ''
    if (playerKey) fetch(`/api/rooms/${encodeURIComponent(roomId)}/publish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-heyha-player': playerKey },
      body: JSON.stringify({ message: JSON.stringify({ type: 'playerEnter', roomId, jueseid, playerKey, enteredAt: Date.now() }) }),
    }).catch(() => {})
    const eventsUrl = new URL(`/api/rooms/${encodeURIComponent(roomId)}/events`, location.href)
    eventsUrl.searchParams.set('client', 'player')
    eventsUrl.searchParams.set('role', jueseid)
    eventsUrl.searchParams.set('after', String(window.__HEYHA_EVENT_CURSOR?.get(roomId) || 0))
    this.events = new EventSource(eventsUrl.pathname + eventsUrl.search)
    this.events.onopen = () => this.setData({ connected: true, status: '已连接，等待主持人推进' })
    this.events.onerror = () => this.setData({ connected: false, status: '连接中断，正在重试' })
    this.events.onmessage = event => {
      try {
        const payload = JSON.parse(event.data)
        if (payload.kind === 'progress') this.setData({ progress: payload.progress || '等待主持人开始' })
        if (payload.kind === 'message') {
          window.__HEYHA_EVENT_CURSOR?.advance(roomId, payload.seq)
          this.handleRoomMessage(payload.message || {})
        }
      } catch {}
    }
  },
  onUnload() { if (this.events) this.events.close() },
  refreshRoom() {
    fetch(`/api/rooms/${encodeURIComponent(this.data.roomId)}`)
      .then(response => response.json())
      .then(room => this.setData({ progress: room.progress || '等待主持人开始' }))
      .catch(() => this.setData({ status: '房间状态读取失败' }))
  },
  handleRoomMessage(message) {
    const roomId = encodeURIComponent(this.data.roomId)
    const jueseid = encodeURIComponent(this.data.jueseid)
    const base = `roomId=${roomId}&jueseid=${jueseid}`
    const target = String(message.targetJueseid || '')
    if (target && target !== this.data.jueseid) return
    if (message.type === 'rescueQuiz') return wx.redirectTo({ url: `/pages/index/jiejiu?${base}&quizToken=${encodeURIComponent(message.quizToken || '')}` })
    if (message.type === 'datingOpen') return wx.redirectTo({ url: `/pages/index/dating?${base}&chapter=${Number(message.chapter || 1)}&bgIndex=${Number(message.bgIndex || 0)}` })
    if (message.type === 'trashWheelOpen') return wx.redirectTo({ url: `/pages/index/dating?${base}&chapter=3&bgIndex=2&openEquipDraw=1&targetJueseid=${jueseid}&drawToken=${encodeURIComponent(message.drawToken || '')}` })
    if (message.type === 'timeGateOpen') return wx.redirectTo({ url: `/pages/index/shiguang?${base}&gateToken=${encodeURIComponent(message.gateToken || '')}` })
    if (message.type === 'farewellLetterOpen') return wx.redirectTo({ url: `/pages/index/libie?${base}&farewellToken=${encodeURIComponent(message.farewellToken || '')}` })
    if (message.type === 'posterOpen') return wx.redirectTo({ url: `/pages/index/haibao?${base}` })
    if (message.type === 'prologue') return this.setData({ progress: '序言已开启', status: '穿越宇宙，收集浪漫因子，拯救浪漫之星。' })
    if (message.type === 'infoRecommend') {
      const entry = message.entries?.[this.data.jueseid]
      if (!entry?.key) return
      const stage = String(entry.key).startsWith('clue2_role_') ? 2 : 1
      const clues = [...this.data.clues.filter(clue => clue.stage !== stage), { ...entry, stage }]
        .sort((a, b) => a.stage - b.stage)
      return this.setData({ clues })
    }
    if (message.type === 'clue') return this.setData({ clue: String(message.text || message.content || message.clue || '') })
    if (message.type === 'playerKick' || message.type === 'playerKicked') return wx.reLaunch({ url: '/pages/index/wanjia' })
    this.refreshRoom()
  },
  openLobby() {
    wx.redirectTo({ url: `/pages/index/dating?roomId=${encodeURIComponent(this.data.roomId)}&jueseid=${encodeURIComponent(this.data.jueseid)}&chapter=1&bgIndex=0` })
  },
})
