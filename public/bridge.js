// Local replacement for the packaged app's GoEasy room transport.
(function () {
  window.__HEYHA_STANDALONE = true
  const landscapePage = 'body:has(.wx-page.wx-active[data-wx-page="/pages/index/dating"],.wx-page.wx-active[data-wx-page="/pages/index/jiejiu"],.wx-page.wx-active[data-wx-page="/pages/index/shiguang"],.wx-page.wx-active[data-wx-page="/pages/index/libie"])'
  const landscapeStyle = document.createElement('style')
  landscapeStyle.textContent = `${landscapePage} #wx-frame{max-width:none}@media(orientation:portrait){${landscapePage} #wx-frame{position:fixed;left:100vw;top:0;margin:0;width:100vh;height:100vw;max-width:none;transform-origin:0 0;transform:rotate(90deg)}}`
  document.head.appendChild(landscapeStyle)
  const query = new URLSearchParams(location.search)
  for (const key of ['hostKey', 'playerKey']) {
    const value = query.get(key)
    if (value) sessionStorage.setItem('heyha:' + key, value)
  }
  const playerKey = sessionStorage.getItem('heyha:playerKey')
  if (playerKey && window.wx?.setStorageSync) window.wx.setStorageSync('jb_player_key', playerKey)
  const credentials = () => ({
    'x-heyha-host': sessionStorage.getItem('heyha:hostKey') || '',
    'x-heyha-player': sessionStorage.getItem('heyha:playerKey') || '',
  })
  const cursors = new Map()
  window.__HEYHA_EVENT_CURSOR = {
    get(room) { return cursors.get(room) || 0 },
    advance(room, seq) { if (Number(seq) > (cursors.get(room) || 0)) cursors.set(room, Number(seq)) },
  }
  const initialRole = new URLSearchParams((query.get('wxshimPage') || '').split('?')[1] || '').get('jueseid') || ''
  const subscriptions = new Map()
  let status = 'disconnected'
  window.__HEYHA_GOEASY = {
    getConnectionStatus() { return status },
    connect(options = {}) {
      status = 'connected'
      queueMicrotask(() => options.onSuccess?.())
    },
    disconnect(options = {}) {
      for (const source of subscriptions.values()) source.close()
      subscriptions.clear()
      status = 'disconnected'
      queueMicrotask(() => options.onSuccess?.())
    },
    pubsub: {
      subscribe(options = {}) {
        const room = String(options.channel || '').replace(/^room_/, '')
        if (!/^\d{6}$/.test(room)) return options.onFailed?.(new Error('无效房间'))
        subscriptions.get(room)?.close()
        const role = String(window.WxShim?.router?.current()?.query?.jueseid || initialRole)
        const url = new URL('/api/rooms/' + room + '/events', location.href)
        url.searchParams.set('after', String(cursors.get(room) || 0))
        url.searchParams.set('client', role ? 'player' : 'host')
        if (role) url.searchParams.set('role', role)
        const source = new EventSource(url.pathname + url.search)
        subscriptions.set(room, source)
        source.onopen = () => options.onSuccess?.()
        source.onerror = () => options.onFailed?.(new Error('房间连接中断'))
        source.onmessage = event => {
          try {
            const payload = JSON.parse(event.data)
            if (subscriptions.get(room) !== source) return
            if (payload.kind === 'message') {
              window.__HEYHA_EVENT_CURSOR.advance(room, payload.seq)
              options.onMessage?.({ content: JSON.stringify(payload.message) })
            }
          } catch (error) { console.error('[heyha] invalid room event', error) }
        }
      },
      unsubscribe(options = {}) {
        const room = String(options.channel || '').replace(/^room_/, '')
        subscriptions.get(room)?.close()
        subscriptions.delete(room)
        options.onSuccess?.()
      },
      publish(options = {}) {
        const room = String(options.channel || '').replace(/^room_/, '')
        fetch('/api/rooms/' + room + '/publish', {
          method: 'POST', headers: { 'content-type': 'application/json', ...credentials() },
          body: JSON.stringify({ message: options.message }),
        }).then(async response => {
          if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || '发送失败')
          options.onSuccess?.()
        }).catch(error => options.onFailed?.(error))
      },
    },
  }

  // The compiled app uses wx.request for room progress and quiz answers. Its
  // bundled auth headers are unrelated to this server; add this room's key.
  const originalRequest = window.wx?.request
  if (originalRequest) window.wx.request = function (options) {
    const url = String(options?.url || '')
    if (url.includes('/addons/shop/')) {
      options = { ...options, header: { ...(options.header || {}), ...credentials() } }
    }
    return originalRequest(options)
  }

  // The packaged poster page uses WeChat's legacy CanvasContext callbacks.
  // Its vendor stubs expose those names but never complete getImageInfo.
  const loadedImages = new Map()
  window.wx.getImageInfo = function (options = {}) {
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.onload = () => {
      loadedImages.set(options.src, image)
      options.success?.({ path: options.src, width: image.naturalWidth, height: image.naturalHeight })
      options.complete?.()
    }
    image.onerror = () => { options.fail?.({ errMsg: 'getImageInfo:fail image load' }); options.complete?.() }
    image.src = options.src
  }
  function posterCanvas() {
    const host = window.WxShim?.router?.current()?.el?.querySelector('wx-canvas') || document.querySelector('wx-canvas')
    if (!host) throw new Error('poster canvas is unavailable')
    let canvas = host.querySelector('canvas')
    if (!canvas) {
      canvas = document.createElement('canvas')
      canvas.width = 900
      canvas.height = 1280
      host.appendChild(canvas)
    }
    return canvas
  }
  window.wx.createCanvasContext = function () {
    const canvas = posterCanvas()
    const context = canvas.getContext('2d')
    context.font = '30px sans-serif'
    return {
      drawImage(src, ...args) { context.drawImage(loadedImages.get(src) || src, ...args) },
      createLinearGradient(...args) { return context.createLinearGradient(...args) },
      setFillStyle(value) { context.fillStyle = value },
      fillRect(...args) { context.fillRect(...args) },
      setFontSize(size) { context.font = `${size}px sans-serif` },
      fillText(...args) { context.fillText(...args) },
      measureText(value) { return context.measureText(value) },
      draw(_reserve, callback) { requestAnimationFrame(() => callback?.()) },
    }
  }
  window.wx.canvasToTempFilePath = function (options = {}) {
    try {
      options.success?.({ tempFilePath: posterCanvas().toDataURL('image/png') })
      options.complete?.()
    } catch (error) { options.fail?.({ errMsg: 'canvasToTempFilePath:fail ' + error.message }); options.complete?.() }
  }
  window.wx.saveImageToPhotosAlbum = function (options = {}) {
    try {
      const link = document.createElement('a')
      link.href = options.filePath
      link.download = '宇宙浪漫指南-海报.png'
      document.body.appendChild(link)
      link.click()
      link.remove()
      options.success?.({ errMsg: 'saveImageToPhotosAlbum:ok' })
      options.complete?.()
    } catch (error) { options.fail?.({ errMsg: 'saveImageToPhotosAlbum:fail ' + error.message }); options.complete?.() }
  }
})()
