# 网上桂林「环境声音」第一期设计说明（IDOK-447）

> 状态：现行
> 负责范围：程序合成的城市环境声（七个声层）、混音/掩蔽规则、偏好设置与响度验收。
> 代码入口：`web/src/ambient/`、`web/src/city-audio.ts`、`web/src/mifen/audio/synth.ts`、`scripts/ambient-mix.mjs`
> 最后核对：2026-12-04

## 架构与复用约束
- **唯一共享 AudioContext**：全部环境声节点挂载在 `web/src/city-audio.ts` 管理的共享 `AudioContext`（`existingCityAudio()` / `resumeCityAudio()`），绝不新建 `new AudioContext()`。
- **主音量与静音联动**：监听 `web/src/walk/ride-sound-pref.ts` 的 `glol:master-volume` 和 `glol:ride-sound`，以及 `web/src/ui/prefs.ts`（`glol.prefs.ambient`）的开关与独立音量。主静音、总音量为 0、环境声关闭或环境音量为 0 时，总线及全部声层输出归 0。
- **复用现有合成链路**：复用 `web/src/mifen/audio/synth.ts` 的 `createPinkNoiseBuffer` 与 `createSafeMasterChain`（28 Hz 高通去直流 → 动态压缩 → `tanh` 软限幅），保证多声层叠加不爆音。
- **首屏零新增字节**：100% 程序合成（无任何外部录音素材文件下载），且 `web/src/main.ts` 仅在首次用户交互（`pointerdown` / `keydown` / `touchstart`）后动态 `import('./ambient')` 懒加载引擎，首次交互前不加载、不解锁、不发声。

## 七层环境声与数据来源

| 声层 | 实时数据来源 | 合成方式 | 活跃 voice |
|---|---|---|---|
| 街道底噪 `street` | `getLatestTraffic().actors` 附近行人密度 + 建成街区系数 | 低频城市空气底噪（55–215 Hz）+ 慢 LFO 呼吸远距人声带通（670 Hz） | 3（常驻） |
| 车流 `traffic` | 直接读 `getLatestTraffic().actors` 的汽车/电驴距离与车速（不另算） | 随车速调频的轮胎风噪带通（290–600 Hz + LFO 起伏）+ 发动机暖低频 | 3（常驻） |
| 水声 `water` | `web/src/look/water.ts` 新增零分配 `distanceToWater(x, z)`（直读已加载块水格探针与远景水体） | 漓江水体流动带通（490 Hz + LFO）+ 细波涟漪带通（2150 Hz + LFO） | 4（常驻） |
| 雨声 `rain` | 直读 `web/src/look/time.ts` 的 `env.rain` | 雨幕带通（1750 Hz）+ 细雨高通（3800–8400 Hz）；下雨压低鸟鸣 88% | 2（常驻） |
| 夜间虫鸣 `crickets` | 直读 `web/src/look/time.ts` 的 `env.night`，近公园/水边略加强 | 无持续底音；每隔 5–14 秒随机短鸣 2–3 声。远鸣更轻（580–760 Hz），偶有较近的回应（850–1100 Hz） | 0（常驻）+ ≤1 瞬态 |
| 山林鸟鸣 `birds` | `manifest.peaks.entries` 峰林距离 + `stream.forest.loaded` 树冠密度 + `surfaceAt` 草地 | 4 种随机间隔短鸣（上升双音/滑音哨声/林间三连音/远鸣），绝不循环整段；入夜与雨天压低 | 0（常驻）+ ≤2 瞬态 |
| 脚步声 `footsteps` | `walker.grounded` / `walker.footSpeed` 按步幅距离触发；`stream.surfaceAt` + `supportAt` 判 4 类地面 | `asphalt`（路面）/ `stone`（石板）/ `grass`（草地）/ `wood`（木桥）四套音色，左右脚微偏音高 | 0（常驻）+ ≤2 瞬态 |

- **掩蔽与低通**：室内（小香港/十字街地下商业/米粉店/冷饮店/室内第一人称）、地下通道/隧道（`tunnels.ts` / `minzu-underpass.ts`）、汽车/公交车内、直升机舱内及骑行时，外景声层统一经由共享低通滤波器与压低增益平滑过渡（≥ 1.5 s），保证现有电单车、直升机、喇叭音效不被盖住；室内脚步声绕过外景低通，保持自然清晰。
- **性能与生命周期**：常驻 12 个 voice，峰值硬上限 `24`；空间采样按 10 Hz 节流，每帧仅更新 `AudioParam`，零节点新建；监听 `visibilitychange` 切后台挂起、回前台恢复。
- **设置面板**：复用 `web/src/ui/settings.ts` 既有青绿山水方拨钮（`.set-switch`）与青线宣纸滑条（`.set-range`），无任何无样式原生控件；手机端（`isStrictMobileDevice()`）默认环境音量为桌面的 60%（`0.6`），偏好持久化在 `glol.prefs.ambient`。

## 响度（`scripts/ambient-mix.mjs`，主音量与环境音量 100%）
| 场景 | 目标 RMS dBFS |
|---|---|
| 步行·繁忙街道 / 车少 | −36 / −42（±2） |
| 江边 / 雨 / 白天鸟鸣 | −38 / −36 / −44（±2），鸟鸣峰值 ≤ −26 |
| 夜虫 | ≤ −65；含长间歇，因此另测短鸣峰值（−54 至 −38 dBFS） |
| 全部声层叠加 | ≤ −32 |
| 骑车·繁忙街道 / 骑车·雨 | ≤ −48 / ≤ −46 |
| 车内、直升机、室内 | ≤ −48 |

电单车（巡航与全速）、喇叭、行驶中的汽车、直升机舱内和公交车厢都要比同场景的环境声高 ≥ 6 dB；脚步峰值约 −26。

夜虫响度表针对无水声的公园。江边只随水声增益抬高近鸣，远鸣、音高和间隔不变。`npm run verify:ambient` 另渲染 180 秒夜间江边，在 580–1100 Hz 频段比较每句前两声和鸣叫前一秒的背景中位数，至少三句须突出 ≥ 6 dB。

## 验收命令
- 单元测试：`node --import tsx --test web/src/ambient/ambient.test.mjs web/src/mifen/audio/audio.test.mjs web/src/drinks/audio/audio.test.mjs`
- 离线渲染、响度表和实机检查（先 `npm run build`）：`npm run verify:ambient -- --live`；慢机器可设 `AMBIENT_LIVE_TIMEOUT`（毫秒）
- 手机低档整帧主线程时间，环境声开/关配对对比：`node scripts/ambient-live.mjs frame`
- 60 秒路线录屏：`node scripts/ambient-live.mjs demo out/ambient`（按 10 Hz 记录真实游戏状态，再离线渲染成连续音频；画面每秒一帧）
