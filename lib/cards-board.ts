import {type Env,Problem,now,sessionAccount,sessionHash} from './auth'

/**
 * 牌局排行榜（IDOK-710）：总榜 + 字牌 / 麻将 / 斗地主四个榜，按胜场排，同胜场局数少的在前。
 * 战绩来自云存档的 cards 块，是客户端上报的，所以榜单只做展示、不发钱；这里只挡掉明显不可能的数字。
 */
const GAMES = ['zipai','mahjong','doudizhu'] as const
type Game = typeof GAMES[number]
export const BOARDS = ['all',...GAMES] as const
type Board = typeof BOARDS[number]
type Score = {plays:number;wins:number}
type Entry = Score & {uid:number;name:string}

/** 牌局 2026-11-30 上线；再快一局也要 15 秒，超出这个节奏的战绩不上榜。 */
const LAUNCH = Date.UTC(2026,10,29,16)/1000
const TOP = 20
const TTL = 60_000
const count = (value:unknown) => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : 0

/** 解析一份 games 片段；坏数据返回 null。 */
export function readScores(text:string|null, at:number):Record<Game,Score>|null {
  if (!text) return null
  let raw:Record<string,{plays?:unknown;wins?:unknown}|undefined>
  try { raw = JSON.parse(text) } catch { return null }
  const out = {} as Record<Game,Score>
  let total = 0
  for (const game of GAMES) {
    const plays = count(raw[game]?.plays), wins = count(raw[game]?.wins)
    if (wins > plays) return null
    out[game] = {plays,wins}
    total += plays
  }
  return total <= Math.max(0,at-LAUNCH)/15 ? out : null
}

const order = (a:Entry, b:Entry) => b.wins-a.wins || a.plays-b.plays || a.uid-b.uid

async function build(db:Env['DB']):Promise<Record<Board,Entry[]>> {
  // 只截出 games 片段，不整份解析存档：payload::jsonb 碰到 \u0000 会整条查询报错。按 updated_at 索引只看牌局上线后的存档。
  const {results} = await db.prepare(`SELECT u.uid,u.nickname,
      substring(p.payload_json from '"cards":[{]"version":1,"games":([{]("[a-z]+":[{][^{}]*[}],{0,1})+[}])') AS games
    FROM player_saves p JOIN users u ON u.id=p.user_id
    WHERE p.updated_at>=? AND u.verified=1 AND u.banned_at=0`).bind(LAUNCH).all<{uid:number;nickname:string;games:string|null}>()
  const boards:Record<Board,Entry[]> = {all:[],zipai:[],mahjong:[],doudizhu:[]}
  const at = now()
  for (const row of results) {
    const scores = readScores(row.games,at)
    if (!scores) continue
    const base = {uid:row.uid,name:row.nickname}
    const all = {plays:0,wins:0}
    for (const game of GAMES) {
      all.plays += scores[game].plays; all.wins += scores[game].wins
      if (scores[game].wins) boards[game].push({...base,...scores[game]})
    }
    if (all.wins) boards.all.push({...base,...all})
  }
  for (const board of BOARDS) boards[board].sort(order)
  return boards
}

let cache:{expires:number;result:Promise<Record<Board,Entry[]>>}|null = null

export async function cardsBoard(request:Request, env:Env) {
  if (request.method !== 'GET') throw new Problem(405,'method','需要 GET')
  // 没登录也能看榜；登录了再带上自己的名次。
  const user = await sessionHash(request).then(hash => sessionAccount(env.DB,hash)).catch(() => null)
  if (!cache || cache.expires <= Date.now()) {
    const result = build(env.DB)
    const entry = cache = {expires:Date.now()+TTL,result}
    result.catch(() => { if (cache === entry) cache = null })
  }
  const all = await cache.result
  const boards = Object.fromEntries(BOARDS.map(board => {
    const list = all[board].map(({uid,...entry},i) => ({rank:i+1,...entry,me:!!user && uid === user.uid}))
    return [board,{top:list.slice(0,TOP),me:list.find(entry => entry.me) ?? null}]
  }))
  return Response.json({boards,signedIn:!!user},{headers:{'Cache-Control':'no-store'}})
}
