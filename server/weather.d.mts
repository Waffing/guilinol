// `server/weather.mjs` 的类型声明：Node 服务直接用 JS 实现，Cloudflare Pages Function
// 需要 import 同一份代码（否则 CF 部署时 /api/weather 会 404），这里只声明它用到的导出。
export type WeatherCategory = 'clear' | 'mist' | 'rain'

export interface WeatherReading {
  source: string
  category: WeatherCategory | null
  text: string | null
  code: number | null
  dayText: string | null
  nightText: string | null
  dayCode: number | null
  nightCode: number | null
  temp: number | null
  humidity: number | null
  wind: number | null
  windDir: number | null
  precip: number | null
  observed: string | null
  rainNext: number[] | null
  rainNextAt: string | null
  sources?: string[]
  stale?: boolean
}

export interface WeatherService {
  get(): Promise<WeatherReading | null>
}

export function createWeatherService(fetchFn?: typeof fetch, clock?: () => number): WeatherService
