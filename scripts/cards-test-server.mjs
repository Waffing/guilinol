/**
 * 牌局联机验证用的极简 RT 服务：只做 join/welcome 与 cards 信封广播。
 * 真实联机服务端在私有运维仓，本文件不参与游戏运行，仅用于双端回归。
 */
import {WebSocketServer} from 'ws'

export function startCardsTestServer() {
  const wss = new WebSocketServer({host: '127.0.0.1', port: 0})
  const clients = new Map()

  wss.on('connection', ws => {
    let me = null
    ws.on('message', raw => {
      let msg
      try { msg = JSON.parse(String(raw)) } catch { return }
      if (!msg || typeof msg !== 'object') return
      if (msg.t === 'join') {
        const uid = Number(String(msg.ticket ?? '').replace(/[^0-9]/g, '')) || 0
        me = {id: `p${uid}`, uid, name: String(msg.name || `玩家${uid}`).slice(0, 32)}
        clients.set(ws, me)
        ws.send(JSON.stringify({
          t: 'welcome', me, online: clients.size,
          players: [...clients.values()].filter(p => p !== me).map(p => ({...p, x: 0, y: 0, z: 0, yaw: 0, v: 0, bike: false})),
        }))
        for (const peer of clients.keys()) if (peer !== ws) {
          peer.send(JSON.stringify({t: 'join', player: {...me, x: 0, y: 0, z: 0, yaw: 0, v: 0, bike: false}}))
        }
        return
      }
      if (msg.t === 'cards' && me) {
        const packet = JSON.stringify({...msg, from: me.uid, name: me.name})
        for (const peer of clients.keys()) peer.send(packet)
      }
    })
    ws.on('close', () => {
      const gone = clients.get(ws)
      clients.delete(ws)
      if (gone) for (const peer of clients.keys()) peer.send(JSON.stringify({t: 'leave', id: gone.id}))
    })
  })

  return new Promise(resolve => {
    wss.once('listening', () => resolve({
      port: wss.address().port,
      online: () => clients.size,
      close: () => new Promise(done => {
        for (const ws of clients.keys()) ws.close()
        wss.close(done)
      }),
    }))
  })
}
