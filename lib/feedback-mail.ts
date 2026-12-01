import {type Env,sendMail,equal,invalid} from './auth'

export async function signature(env:Env,user:string){
  if(!env.BRIDGE_TOKEN)throw Error('Missing signing secret')
  const bytes=new TextEncoder(),key=await crypto.subtle.importKey('raw',bytes.encode(env.BRIDGE_TOKEN),{name:'HMAC',hash:'SHA-256'},false,['sign'])
  return [...new Uint8Array(await crypto.subtle.sign('HMAC',key,bytes.encode('feedback-unsubscribe:'+user)))].map(n=>n.toString(16).padStart(2,'0')).join('')
}
export async function unsubscribe(env:Env,url:URL){
  const user=url.searchParams.get('user')??'',sig=url.searchParams.get('sig')??''
  if(!user||!/^[0-9a-f]{64}$/.test(sig)||!equal(await signature(env,user),sig))invalid()
  await env.DB.prepare('UPDATE users SET notify_email=0 WHERE id=?').bind(user).run();return new Response('反馈邮件提醒已关闭',{headers:{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'}})
}
// 同一个人两封反馈邮件至少隔一小时；这段时间里攒下的多条反馈合并成一封（IDOK-663）。
const USER_GAP=3600,RETRY_GAP=600
type MailRow={feedback_id:string;summary:string;title:string;status:string;email:string;user:string}
const closed=['resolved','unbanned','upheld','rejected','duplicate']
/** 一个人本轮的所有提醒 → 一封邮件：先列要补充的，再列处理结果，最后致谢。 */
export function composeMail(rows:Pick<MailRow,'feedback_id'|'summary'|'title'|'status'>[],unsubscribeUrl:string){
  const ask=rows.filter(row=>row.status!=='live'&&!closed.includes(row.status)),done=rows.filter(row=>closed.includes(row.status)),live=rows.filter(row=>row.status==='live')
  const one=rows.length===1?rows[0]!.title:''
  const subject=ask.length?(one?`需要补充：${one}`:`有 ${ask.length} 条反馈需要你补充`):done.length?(one?`处理结果：${one}`:'你的反馈有处理结果'):one?`感谢反馈：${one}`:`感谢你的 ${live.length} 条反馈`
  const section=(heading:string,items:typeof rows)=>items.length?[`【${heading}】`,...items.flatMap(row=>[`· ${row.title}`,row.summary,`https://glol.rcpd.cc/?feedback=${row.feedback_id}`,''])]:[]
  return {subject,text:[
    ...section('需要你补充',ask),
    ...(ask.length?['请打开上面的链接，或在游戏里点「反馈 → 我的反馈」，直接在那里补充文字和照片。','']:[]),
    ...section('处理结果',done),...section('已上线，谢谢你',live),
    '这是系统自动发送的邮件，回信我们收不到，请在游戏内回复。',`关闭提醒：${unsubscribeUrl}`].join('\n')}
}
export async function flushMail(env:Env){
  const rows=await env.DB.prepare(`SELECT m.feedback_id,m.summary,f.title,f.status,u.email,u.id AS "user" FROM feedback_mail m JOIN feedback f ON m.feedback_id=f.id JOIN users u ON u.id=f.user_id WHERE m.summary!='' AND u.notify_email=1 AND u.email NOT LIKE '%@social.invalid' AND NOT EXISTS(SELECT 1 FROM feedback_mail sent JOIN feedback mine ON mine.id=sent.feedback_id WHERE mine.user_id=u.id AND sent.next_at>unixepoch()) ORDER BY m.next_at,m.feedback_id LIMIT 200`).all<MailRow>()
  const users=new Map<string,MailRow[]>()
  for(const row of rows.results)users.set(row.user,[...(users.get(row.user)??[]),row])
  for(const [user,pending] of [...users].slice(0,30)){
    const mine:MailRow[]=[]
    for(const row of pending){
      const claimed=await env.DB.prepare(`UPDATE feedback_mail SET next_at=unixepoch()+${USER_GAP},summary='' WHERE feedback_id=? AND summary=? AND next_at<=unixepoch()`).bind(row.feedback_id,row.summary).run()
      if(claimed.meta.changes)mine.push(row)
    }
    if(!mine.length)continue
    try{
      const {subject,text}=composeMail(mine,`https://glol.rcpd.cc/api/unsubscribe?user=${user}&sig=${await signature(env,user)}`)
      await sendMail(env,mine[0]!.email,subject,text)
    }catch{
      for(const row of mine)await env.DB.prepare(`UPDATE feedback_mail SET next_at=unixepoch()+${RETRY_GAP},summary=CASE WHEN summary='' THEN ? ELSE ?||summary END WHERE feedback_id=?`).bind(row.summary,row.summary+'\n',row.feedback_id).run()
    }
  }
}
