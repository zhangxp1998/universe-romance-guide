import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = path.resolve(process.argv[2] || '')
const output = path.resolve(process.argv[3] || '')
if (!process.argv[2] || !process.argv[3] || source === output) {
  throw new Error('usage: node build-package.mjs <decompiled-merchant-package> <standalone-output>')
}

await fs.access(path.join(source, 'pages/index/dm.js'))
await fs.rm(output, { recursive: true, force: true })
await fs.cp(source, output, { recursive: true })

async function edit(relative, transform) {
  const file = path.join(output, relative)
  const before = await fs.readFile(file, 'utf8')
  const after = transform(before)
  if (after === before) throw new Error(`package patch did not match ${relative}`)
  await fs.writeFile(file, after)
}

await edit('common/main.js', source => source.replace(
  /var w = i\.default && i\.default\.default \? i\.default\.default : i\.default, P = w\.getInstance\(\{\s*host: "hangzhou\.goeasy\.io",\s*appkey: "[^"]+",\s*modules: \[ "pubsub" \]\s*\}\);/,
  'var P = window.__HEYHA_GOEASY;'
))
await edit('common/vendor.js', source => source
  .replace('baseUrl: "https://laixir.xiaobode.site/"', 'baseUrl: ""')
  .replace('if (!n.includes(i) && !r.vuex_token)', 'if (!window.__HEYHA_STANDALONE && !n.includes(i) && !r.vuex_token)'))
await edit('pages/index/fangjian.js', source => source.replace(
  'if (n.vuex_token) {', 'if (n.vuex_token || window.__HEYHA_STANDALONE) {'
))

// The packaged DM console sends generic placeholder text over the real
// farewell letter. Reuse the letter already bundled in the player page.
const farewellSource = await fs.readFile(path.join(output, 'pages/index/libie.js'), 'utf8')
const letterArray = farewellSource.match(/letterTextDisplay: (\[[^\]]+\])\.join\("\\n"\)/)?.[1]
if (!letterArray) throw new Error('bundled farewell letter not found')
await edit('pages/index/dm.js', source => source
  .replace(/a = \[ "致你们："[\s\S]*?"—— NPC_档案员" \]\.join\("\\n"\)/, `a = ${letterArray}.join("\\n")`)
  .replace('npcName: "NPC_档案员",\n                                        letterText: a', 'npcName: "——小指南",\n                                        letterText: a'))

// Show the newest released clue when the player opens the information library.
await edit('pages/index/dating.js', source => source
  .replace('handleBottomAction: function(t) {', 'openStandaloneClues: function() { this.handleBottomAction("信息词条库"); },\n                    handleBottomAction: function(t) {')
  .replace(
    'this.selectedArchiveEntryKey = t.defaultKey, this.profileArchiveVisible = !0,',
    'this.selectedArchiveEntryKey = "info" === this.archiveType && this.receivedInfoStage ? (this.infoEntries.find(function(e) { return /^clue2_role_|^recommend_role_/.test(String(e.key || "")); }) || {}).key || t.defaultKey : t.defaultKey, this.profileArchiveVisible = !0,'
  ))
await edit('pages/index/dating.wxml', source => source
  .replace(
    `<view catchtouchmove="__e" class="dt-root data-v-cb6b7e12" data-event-opts="{{[ [ 'touchmove',[ [ 'noopTouchMove',['$event'] ] ] ] ]}}">`,
    '<view class="dt-root data-v-cb6b7e12">',
  )
  .replace(
    '        <view class="dt-bottom-actions data-v-cb6b7e12">',
    '        <view bindtap="__e" class="heyha-clue-banner data-v-cb6b7e12" data-event-opts="{{[ [ \'tap\',[ [ \'openStandaloneClues\',[\'$event\'] ] ] ] ]}}" wx:if="{{infoHasUnread}}">新线索已发布 · 点此查看</view>\n        <view class="dt-bottom-actions data-v-cb6b7e12">',
  ))
await fs.appendFile(path.join(output, 'pages/index/dating.wxss'), '\n.dt-root.data-v-cb6b7e12{width:100%!important;height:100%!important}.heyha-clue-banner.data-v-cb6b7e12{align-self:center;flex-shrink:0;position:relative;margin:5px 0;padding:7px 15px;border:1px solid #ffe184;border-radius:999px;background:rgba(22,19,64,.92);box-shadow:0 0 18px rgba(255,225,132,.45);color:#fff4ce;font-size:14px;font-weight:700;z-index:20}.dt-bottom-actions.data-v-cb6b7e12{position:relative;z-index:20}\n')
await fs.appendFile(path.join(output, 'pages/index/jiejiu.wxss'), '\n.jj-root.data-v-0db89f12{height:100%!important}\n')
await fs.appendFile(path.join(output, 'pages/index/shiguang.wxss'), '\n.root{width:100%!important;height:100%!important}\n')
await fs.appendFile(path.join(output, 'pages/index/libie.wxss'), '\n.lb-root.data-v-39a9aa40{height:100%!important}.lb-bye-gif.data-v-39a9aa40{width:100%!important;height:100%!important}\n')

const appJsonPath = path.join(output, 'app.json')
const appJson = JSON.parse(await fs.readFile(appJsonPath, 'utf8'))
if (!appJson.pages.includes('pages/index/wanjia')) appJson.pages.push('pages/index/wanjia')
await fs.writeFile(appJsonPath, JSON.stringify(appJson))

const lobbyDir = path.join(output, 'pages/index')
for (const suffix of ['js', 'json', 'wxml', 'wxss']) {
  await fs.copyFile(path.join(here, `player-lobby/wanjia.${suffix}`), path.join(lobbyDir, `wanjia.${suffix}`))
}

const catalogTag = path.join(output, '.wxshim-catalog-release.json')
try {
  const catalog = JSON.parse(await fs.readFile(catalogTag, 'utf8'))
  catalog.name = '宇宙浪漫指南'
  await fs.writeFile(catalogTag, JSON.stringify(catalog))
} catch {}
console.log(`standalone package: ${output}`)
