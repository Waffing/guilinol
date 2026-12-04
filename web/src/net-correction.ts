/**
 * 残差校正。
 *
 * 播放头决定「应该画在哪一刻」，但样本和画面之间会有误差：断流恢复、传送、
 * 服务端抖动都会让插值结果跳一截。直接把画面钉过去就是跳，所以把差值记下来
 * 逐帧吃掉。
 *
 * 关键设计：残差只在「目标位置发生跳变」时记录一次，之后每帧只衰减。
 * 如果每帧都用「目标 - 当前渲染位置」重新算残差，衰减会被立刻重置回满值，
 * 等于没做平滑——这是这类实现最常见的错法。
 *
 * 两档处理：
 *  - 跳变在阈值内：记为残差，按 exp(-dt*DECAY) 逐帧吃掉，画面滑过去。
 *  - 跳变超过阈值：这是传送/长断流，直接对齐并清零，不做无意义追赶。
 *
 * 阈值取 max(5m, v*0.5s)：跑得越快允许的平滑量越大，站着不动时收紧。
 */

/** 最小阈值（米）。低于这个距离的误差永远靠平滑吃掉。 */
const MIN_LIMIT = 5
/** 按速度放宽的系数：v*LIMIT_SECONDS 秒能跑多远，就允许多少误差。 */
const LIMIT_SECONDS = 0.5
/** 衰减时间常数（1/s）。12 对应约 83ms，肉眼只觉得「跟得紧」而不是跳。 */
const DECAY = 12

const wrap = (a:number) => Math.atan2(Math.sin(a),Math.cos(a))

export interface Correction {
  /** 当前需要补的偏移量（相对上一次的渲染位置）。 */
  x:number;y:number;z:number;yaw:number
  /**
   * 报告这一帧的目标位置，返回 render 应该设到的位置。
   * 内部自己判断这是「正常推进」「抖动」还是「跳变」，调用方不用区分。
   */
  apply(dt:number,target:{x:number;y:number;z:number;yaw:number;v?:number},render:{x:number;y:number;z:number;yaw:number}):void
  /** 当前残差模长，诊断用。 */
  magnitude():number
  /** 清空残差（换会话、传送后调用）。 */
  clear():void
}

export function createCorrection(): Correction {
  /** 已消费的目标位置，用来检测「目标本身跳了」而不是「我们又补了一点」。 */
  let lastX=0,lastY=0,lastZ=0,lastYaw=0
  let primed=false

  const self:Correction = {
    x:0,y:0,z:0,yaw:0,
    apply(dt,target,render){
      if(!primed){
        // 第一次：直接对齐，避免开局从原点滑过来
        primed=true
        lastX=target.x;lastY=target.y;lastZ=target.z;lastYaw=target.yaw
        self.x=self.y=self.z=self.yaw=0
        render.x=target.x;render.y=target.y;render.z=target.z;render.yaw=target.yaw
        return
      }
      // 目标这一帧跳了多少（相对上一帧的目标，不是相对渲染位置）
      const jumpX=target.x-lastX,jumpY=target.y-lastY,jumpZ=target.z-lastZ
      const jumpLength=Math.hypot(jumpX,jumpY,jumpZ)
      const turn=Math.abs(wrap(target.yaw-lastYaw))
      const speed=Math.abs(target.v??0)
      const limit=Math.max(MIN_LIMIT,speed*LIMIT_SECONDS)
      // 角度也要参与「跳变」判定：纯转向（原地转身、急停转身）位置一点没动，
      // 只看位移会漏掉，结果画面瞬间翻过去。
      const turning=turn>0.35
      // 正常推进时目标每帧只走一点点，这时不该重算残差，只让已有的残差衰减。
      // 只有目标「一步跳很远」或「一下转很多」才把它记成新的残差。
      if((jumpLength>0.5&&jumpLength<=limit)||turning){
        // 在阈值内的跳变：把「渲染位置和目标新位置」的差记成残差
        self.x=render.x-target.x
        self.y=render.y-target.y
        self.z=render.z-target.z
        self.yaw=wrap(render.yaw-target.yaw)
      }else if(jumpLength>limit){
        // 超过阈值：传送或长断流，硬对齐
        self.x=self.y=self.z=self.yaw=0
        lastX=target.x;lastY=target.y;lastZ=target.z;lastYaw=target.yaw
        render.x=target.x;render.y=target.y;render.z=target.z;render.yaw=target.yaw
        return
      }
      lastX=target.x;lastY=target.y;lastZ=target.z;lastYaw=target.yaw
      // 每帧吃掉一部分残差，与帧率无关
      const keep=Math.exp(-dt*DECAY)
      self.x*=keep;self.y*=keep;self.z*=keep;self.yaw*=keep
      render.x=target.x+self.x
      render.y=target.y+self.y
      render.z=target.z+self.z
      render.yaw=target.yaw+self.yaw
    },
    magnitude(){return Math.hypot(self.x,self.y,self.z)},
    clear(){self.x=self.y=self.z=self.yaw=0;primed=false},
  }
  return self
}
