import assert from 'node:assert/strict'

// IDOK-710 牌局排行榜：排序、自己的名次、封号/作假/坏存档都不上榜、空字节不会拖垮查询。
export async function cardsBoardTest({me,sql,api}) {
  const at=Math.floor(Date.now()/1000)
  const add=async(id,nickname,games,{banned=0,extra={}}={})=>{
    await sql(`INSERT INTO users(id,email,nickname,salt,digest,verified,banned_at) VALUES('${id}','${id}@example.test','${nickname}','','',1,${banned})`)
    await save(id,games,extra)
  }
  const save=(id,games,extra={})=>{
    const full=Object.fromEntries(['zipai','mahjong','doudizhu'].map(game=>[game,{plays:0,wins:0,best:0,lastAt:0,...games[game]}]))
    const payload=JSON.stringify({schemaVersion:2,...extra,cards:{version:1,games:full,bonusDay:'',recentActions:[]},money:1})
    return sql(`INSERT INTO player_saves(user_id,payload_json,client_updated_at,updated_at) VALUES('${id}','${payload}',${at},${at})`)
  }
  await add('cb-a','甲',{zipai:{plays:9,wins:5},mahjong:{plays:4,wins:2}})
  await add('cb-b','乙',{zipai:{plays:6,wins:5}},{extra:{note:'\u0000'}})
  await add('cb-cheat','作假',{doudizhu:{plays:99999999,wins:99999999}})
  await add('cb-odd','胜多于局',{doudizhu:{plays:1,wins:9}})
  await add('cb-ban','封号',{doudizhu:{plays:9,wins:9}},{banned:1})
  await add('cb-none','没赢过',{doudizhu:{plays:3}})
  await sql(`DELETE FROM player_saves WHERE user_id='${me.id}'`)
  await save(me.id,{doudizhu:{plays:8,wins:3}})
  const {boards,signedIn}=await api('cards/boards')
  assert.equal(signedIn,true)
  assert.deepEqual(boards.all.top.map(row=>[row.rank,row.name,row.wins,row.plays]),[[1,'甲',7,13],[2,'乙',5,6],[3,me.nickname,3,8]])
  assert.deepEqual(boards.zipai.top.map(row=>row.name),['乙','甲'])
  assert.deepEqual(boards.mahjong.top.map(row=>row.name),['甲'])
  assert.deepEqual(boards.doudizhu.top.map(row=>[row.name,row.me]),[[me.nickname,true]])
  assert.equal(boards.all.me.rank,3);assert.equal(boards.zipai.me,null)
  assert.ok(!JSON.stringify(boards).includes('@'))
  const anon=await api('cards/boards',null,200,null,{headers:{Cookie:''}})
  assert.equal(anon.signedIn,false);assert.equal(anon.boards.all.me,null)
  await api('cards/boards',{},405,'method')
  await sql(`DELETE FROM player_saves WHERE user_id='${me.id}' OR user_id LIKE 'cb-%'; DELETE FROM users WHERE id LIKE 'cb-%'`)
  console.log('Cards boards: four rankings, own rank, banned/forged/NUL saves handled')
}
