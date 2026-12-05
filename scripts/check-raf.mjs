// 动画循环白名单（IDOK-928/1005）：游戏每帧逻辑只能挂在 main.ts 的 createGameLoop 上。
// 这里列出 web/src 里仍允许直接调用 requestAnimationFrame / setAnimationLoop 的文件和次数上限。
// 新文件出现调用、或已登记文件的调用次数增加时失败；次数减少时提醒收紧上限。规则见 docs/game-loop.md「动画循环白名单」。
import {readdirSync, readFileSync, statSync} from 'node:fs'
import {join, relative} from 'node:path'
import {fileURLToPath} from 'node:url'

/** kind：main 主循环本身；screen 独立画布、主循环暂停或不渲染城市时运行；bounded 有时长或队列上限的短循环；once 只等一两帧（加 class、聚焦、量布局、合并重绘）。 */
export const allowed = {
  'shader-warmup.ts': {max: 5, kind: 'main', why: 'glGuard 持有主循环 setAnimationLoop；另有着色器按 8 ms 切片编译，队列空即停'},
  'main.ts': {max: 1, kind: 'once', why: '?verify 的 freeze() 等一帧后停主循环'},
  'ui/cover/index.ts': {max: 2, kind: 'screen', why: '封面独立画布，进城前运行，隐藏页面时停'},
  'intro/index.ts': {max: 4, kind: 'screen', why: '开场影片约 53 s，结束或跳过即停；另有音量淡出和加 class'},
  'ui/creator-stage.ts': {max: 8, kind: 'screen', why: '捏人台独立画布，关闭即停；另有 220 ms 颜色过渡'},
  'cards/table3d.ts': {max: 3, kind: 'screen', why: '牌桌独立渲染器，牌局面板盖住城市、主循环不画城时运行'},
  'fishing/inspect.ts': {max: 4, kind: 'screen', why: '看鱼弹窗独立渲染器，弹窗关闭即停'},
  'traffic-duty/fine-terminal/ui.ts': {max: 2, kind: 'bounded', why: '罚单终端会话，完成或取消即停'},
  'drinks/staff/hud.ts': {max: 2, kind: 'bounded', why: '摇杯节拍圈，只在摇杯面板打开时跑'},
  'ui/compensation-banner.ts': {max: 2, kind: 'bounded', why: '420 ms 金额滚动'},
  'cards/anim.ts': {max: 3, kind: 'bounded', why: '数字滚动有时长；指针倾斜合并为每帧一次'},
  'play/index.ts': {max: 3, kind: 'bounded', why: 'flyCamera 定时镜头过渡（待迁入 camera）；另两处加 class'},
  'traffic/parking-bay-audit.ts': {max: 2, kind: 'bounded', why: '验收脚本数 30 帧绘制'},
  'landmarks.ts': {max: 1, kind: 'bounded', why: '地标解码队列每帧取一个，队列空即停'},
  'tile-grid.ts': {max: 2, kind: 'bounded', why: '分块任务按毫秒预算切片，任务做完即停'},
  'achievements/ui.ts': {max: 3, kind: 'once', why: '加 show class'},
  'admin.ts': {max: 3, kind: 'once', why: '管理页首次画图、恢复滚动'},
  'cards/index.ts': {max: 3, kind: 'once', why: '合并重绘、加 class'},
  'drinks/npc/preview.ts': {max: 1, kind: 'once', why: '等一帧'},
  'drone/index.ts': {max: 1, kind: 'once', why: '显示遮罩'},
  'mifen/upgrade.ts': {max: 1, kind: 'once', why: '加 class'},
  'onboarding/guide.ts': {max: 1, kind: 'once', why: '加 class'},
  'play/map.ts': {max: 2, kind: 'once', why: '布局后重画、定位'},
  'traffic-duty/story/portraits.ts': {max: 1, kind: 'once', why: '让出一帧'},
  'ui/about.ts': {max: 1, kind: 'once', why: '量布局后滚动'},
  'ui/account.ts': {max: 1, kind: 'once', why: '聚焦'},
  'ui/chat.ts': {max: 1, kind: 'once', why: '聚焦'},
  'ui/creator.ts': {max: 1, kind: 'once', why: '合并捏脸更新'},
  'ui/feedback-camera.ts': {max: 1, kind: 'once', why: '加 class'},
  'ui/feedback.ts': {max: 3, kind: 'once', why: '合并滚动提示、等一帧截图、淡入'},
  'ui/guide.ts': {max: 2, kind: 'once', why: '布局后定位、加 class'},
  'ui/home.ts': {max: 1, kind: 'once', why: '显示并聚焦'},
  'ui/loading.ts': {max: 5, kind: 'once', why: '双帧等待、加 class'},
  'ui/mobile-layout-editor.ts': {max: 1, kind: 'once', why: '布局后画参考线'},
  'ui/mp-gate.ts': {max: 1, kind: 'once', why: '加 class'},
  'ui/mp-roster-panel.ts': {max: 1, kind: 'once', why: '加 class'},
  'ui/update-check.ts': {max: 1, kind: 'once', why: '加 class'},
  'walk/index.ts': {max: 2, kind: 'once', why: '双帧后加载载具'},
}

const pattern = /\b(?:requestAnimationFrame|setAnimationLoop)\s*\(/g

export function countCalls(root) {
  const counts = {}
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (/\.(ts|tsx|mjs|js)$/.test(name) && !/\.test\./.test(name)) {
        const n = (readFileSync(path, 'utf8').match(pattern) ?? []).length
        if (n) counts[relative(root, path).split('\\').join('/')] = n
      }
    }
  }
  walk(root)
  return counts
}

export function checkCalls(counts, list = allowed) {
  const errors = [], notes = []
  for (const [file, n] of Object.entries(counts)) {
    const entry = list[file]
    if (!entry) errors.push(`${file}: ${n} 处 requestAnimationFrame/setAnimationLoop 未登记。每帧逻辑请注册到 main.ts 的 createGameLoop，纯 UI 动画用 CSS。`)
    else if (n > entry.max) errors.push(`${file}: ${n} 处，超过白名单上限 ${entry.max}（${entry.why}）。`)
    else if (n < entry.max) notes.push(`${file}: 只剩 ${n} 处，请把 scripts/check-raf.mjs 的上限从 ${entry.max} 收紧到 ${n}。`)
  }
  for (const file of Object.keys(list)) if (!counts[file]) notes.push(`${file}: 已无调用，请从白名单删除。`)
  return {errors, notes}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../web/src', import.meta.url))
  const {errors, notes} = checkCalls(countCalls(root))
  for (const note of notes) console.warn('提醒：' + note)
  for (const error of errors) console.error('错误：' + error)
  console.log(`check:raf：${errors.length} 个错误，${notes.length} 个提醒`)
  process.exit(errors.length ? 1 : 0)
}
