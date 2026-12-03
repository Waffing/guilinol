// Validated binary/script asset fetching with single retry and HTML/truncation rejection.
// Prevents Rapier WASM ArrayBufferView errors (Safari/WebView), CDN truncation aborts,
// and Three.js KTX2Loader concatenating SPA HTML fallback into its Blob Worker.

export interface AssetFetchFailure {
  url: string
  status?: number
  contentType?: string
  bytes?: number
  expectedBytes?: number
  reason: string
}

export function isHtmlContentType(contentType: string | null | undefined): boolean {
  return Boolean(contentType && /\b(?:text\/html|application\/xhtml\+xml)\b/i.test(contentType))
}

export function looksLikeHtmlBytes(buffer: ArrayBuffer): boolean {
  const bytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 128))
  let i = 0
  // Skip UTF-8 BOM if present
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) i = 3
  while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)) i++
  return i < bytes.length && bytes[i] === 0x3c // '<'
}

export function hasWasmMagic(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 8) return false
  const header = new Uint8Array(buffer, 0, 4)
  return header[0] === 0x00 && header[1] === 0x61 && header[2] === 0x73 && header[3] === 0x6d
}

export function hasMagicBytes(buffer: ArrayBuffer, expected: readonly number[]): boolean {
  if (!expected.length) return true
  if (buffer.byteLength < expected.length) return false
  const header = new Uint8Array(buffer, 0, expected.length)
  for (let i = 0; i < expected.length; i++) {
    if (header[i] !== expected[i]) return false
  }
  return true
}

export function isTruncatedResponse(response: Pick<Response, 'headers'>, byteLength: number): number | null {
  const encoding = response.headers.get('content-encoding')
  if (encoding && encoding.trim().toLowerCase() !== 'identity') return null
  const rawLength = response.headers.get('content-length')
  if (!rawLength) return null
  const expected = Number(rawLength)
  if (!Number.isFinite(expected) || expected <= 0) return null
  return byteLength < expected ? expected : null
}

export type AssetFailureReporter = (info: AssetFetchFailure, error: unknown) => void

let failureReporter: AssetFailureReporter | null = null

export function setAssetFailureReporter(reporter: AssetFailureReporter | null): void {
  failureReporter = reporter
}

export function reportAssetFailure(info: AssetFetchFailure, error: unknown): void {
  console.warn('[asset-fetch] load failed', info, error)
  try {
    failureReporter?.(info, error)
  } catch {
    // Reporter failure must never mask the primary asset error.
  }
}

// 纯传输失败（断网、CORS、连接中断）：Chrome/Safari/Firefox 三种措辞归并成一个原因，
// 让上层按一条 warning 聚合，而不是按措辞拆成多条 error（IDOK-715 4/C/6/Q/N/M/V）。
const TRANSPORT_RE = /failed to fetch|load failed|networkerror|network request failed|net::err|connection (?:closed|reset|aborted)|the network connection was lost/i
export function isTransportFailure(message: string): boolean {
  return TRANSPORT_RE.test(message)
}
function transportReason(message: string): string {
  if (!message) return 'network-error'
  return isTransportFailure(message) ? 'network-transport' : `network-error: ${message}`
}

export function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return signal?.aborted ? Promise.reject(signal.reason) : Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason)
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export async function fetchValidatedAsset(
  url: string,
  options: {
    fetchFn?: typeof fetch
    retries?: number
    retryDelayMs?: number
    signal?: AbortSignal
    progress?: (done: number, total: number) => void
    onResponse?: (response: Response) => void
    onFailure?: AssetFailureReporter
    expectedMagic?: readonly number[]
    minBytes?: number
    allowEmpty?: boolean
  } = {},
): Promise<ArrayBuffer> {
  const fetchFn = options.fetchFn ?? fetch
  const retries = options.retries ?? 2
  const retryDelayMs = options.retryDelayMs ?? 350
  let lastError: unknown
  let lastInfo: AssetFetchFailure = { url, reason: 'unknown' }

  for (let attempt = 0; attempt <= retries; attempt++) {
    let attemptInfo: AssetFetchFailure | null = null
    let responseStatus: number | undefined
    let responseContentType: string | undefined
    let retryable = true
    try {
      const response = await fetchFn(url, { signal: options.signal })
      options.onResponse?.(response)
      responseStatus = response.status
      responseContentType = response.headers.get('content-type') ?? ''
      if (!response.ok) {
        retryable = response.status >= 500 || response.status === 408 || response.status === 429
        attemptInfo = { url, status: response.status, contentType: responseContentType, reason: `http-${response.status}` }
        lastInfo = attemptInfo
        throw new Error(`${url}: HTTP ${response.status}`)
      }
      if (isHtmlContentType(responseContentType)) {
        attemptInfo = { url, status: response.status, contentType: responseContentType, reason: 'html-content-type' }
        lastInfo = attemptInfo
        throw new Error(`${url}: unexpected HTML response (${responseContentType})`)
      }
      let data: ArrayBuffer
      const total = Number(response.headers.get('content-length'))
      if (options.progress && total > 0 && response.body) {
        const reader = response.body.getReader()
        const parts: Uint8Array<ArrayBuffer>[] = []
        let done = 0
        while (true) {
          const part = await reader.read()
          if (part.done) break
          parts.push(part.value as Uint8Array<ArrayBuffer>)
          done += part.value.length
          options.progress(done, Math.max(done, total))
        }
        data = await new Blob(parts).arrayBuffer()
      } else {
        data = await response.arrayBuffer()
      }
      const expectedBytes = isTruncatedResponse(response, data.byteLength)
      if (expectedBytes !== null) {
        attemptInfo = {
          url,
          status: response.status,
          contentType: responseContentType,
          bytes: data.byteLength,
          expectedBytes,
          reason: 'truncated',
        }
        lastInfo = attemptInfo
        throw new Error(`${url}: truncated response (${data.byteLength}/${expectedBytes} B)`)
      }
      if (!options.allowEmpty && data.byteLength === 0) {
        attemptInfo = {
          url,
          status: response.status,
          contentType: responseContentType,
          bytes: 0,
          reason: 'empty-payload',
        }
        lastInfo = attemptInfo
        throw new Error(`${url}: empty response payload`)
      }
      if (options.minBytes !== undefined && data.byteLength < options.minBytes) {
        attemptInfo = {
          url,
          status: response.status,
          contentType: responseContentType,
          bytes: data.byteLength,
          expectedBytes: options.minBytes,
          reason: 'too-small',
        }
        lastInfo = attemptInfo
        throw new Error(`${url}: payload too small (${data.byteLength}/${options.minBytes} B)`)
      }
      if (looksLikeHtmlBytes(data)) {
        attemptInfo = {
          url,
          status: response.status,
          contentType: responseContentType,
          bytes: data.byteLength,
          reason: 'html-payload',
        }
        lastInfo = attemptInfo
        throw new Error(`${url}: unexpected HTML payload`)
      }
      if (options.expectedMagic?.length && !hasMagicBytes(data, options.expectedMagic)) {
        attemptInfo = {
          url,
          status: response.status,
          contentType: responseContentType,
          bytes: data.byteLength,
          reason: 'bad-magic',
        }
        lastInfo = attemptInfo
        throw new Error(`${url}: unexpected binary header`)
      }
      options.progress?.(data.byteLength, data.byteLength)
      return data
    } catch (error) {
      lastError = error
      if (!attemptInfo) {
        const message = error instanceof Error ? error.message : String(error ?? '')
        lastInfo = {
          url,
          ...(responseStatus !== undefined ? { status: responseStatus } : {}),
          ...(responseContentType !== undefined ? { contentType: responseContentType } : {}),
          reason: transportReason(message),
        }
      }
      if (options.signal?.aborted) throw error
      if (!retryable || attempt >= retries) break
      await wait(retryDelayMs * (attempt + 1), options.signal)
    }
  }

  ;(options.onFailure ?? reportAssetFailure)(lastInfo, lastError)
  if (lastError instanceof Error) {
    Object.assign(lastError, { assetFailure: lastInfo })
  }
  throw lastError
}

export async function fetchValidatedWasm(
  url: string,
  options: {
    fetchFn?: typeof fetch
    retries?: number
    retryDelayMs?: number | ((retry: number) => number)
    requestUrl?: (attempt: number) => string
    failureMessage?: string
    signal?: AbortSignal
    onFailure?: AssetFailureReporter
  } = {},
): Promise<ArrayBuffer> {
  const fetchFn = options.fetchFn ?? fetch
  const retries = options.retries ?? 1
  const retryDelayMs = options.retryDelayMs ?? 450
  let lastError: unknown
  let lastInfo: AssetFetchFailure = { url, reason: 'unknown' }

  for (let attempt = 0; attempt <= retries; attempt++) {
    let attemptInfo: AssetFetchFailure | null = null
    let responseStatus: number | undefined
    let responseContentType: string | undefined
    try {
      const response = await fetchFn(options.requestUrl?.(attempt) ?? url, { credentials: 'same-origin', signal: options.signal })
      responseStatus = response.status
      responseContentType = response.headers.get('content-type') ?? ''
      if (!response.ok) {
        attemptInfo = { url, status: response.status, contentType: responseContentType, reason: `http-${response.status}` }
        lastInfo = attemptInfo
        throw new Error(`WASM HTTP ${response.status} (${url})`)
      }
      if (isHtmlContentType(responseContentType)) {
        attemptInfo = { url, status: response.status, contentType: responseContentType, reason: 'html-content-type' }
        lastInfo = attemptInfo
        throw new Error(`WASM returned HTML (${responseContentType})`)
      }
      const buffer = await response.arrayBuffer()
      const expectedBytes = isTruncatedResponse(response, buffer.byteLength)
      if (expectedBytes !== null) {
        attemptInfo = {
          url,
          status: response.status,
          contentType: responseContentType,
          bytes: buffer.byteLength,
          expectedBytes,
          reason: 'truncated',
        }
        lastInfo = attemptInfo
        throw new Error(`WASM truncated (${buffer.byteLength}/${expectedBytes} B)`)
      }
      if (looksLikeHtmlBytes(buffer) || !hasWasmMagic(buffer)) {
        attemptInfo = {
          url,
          status: response.status,
          contentType: responseContentType,
          bytes: buffer.byteLength,
          reason: 'invalid-wasm-magic',
        }
        lastInfo = attemptInfo
        throw new Error(`WASM invalid binary header (${buffer.byteLength} B)`)
      }
      return buffer
    } catch (error) {
      lastError = error
      if (!attemptInfo) {
        const message = error instanceof Error ? error.message : String(error ?? '')
        lastInfo = {
          url,
          ...(responseStatus !== undefined ? { status: responseStatus } : {}),
          ...(responseContentType !== undefined ? { contentType: responseContentType } : {}),
          reason: transportReason(message),
        }
      }
      if (options.signal?.aborted) throw error
      if (attempt < retries) {
        console.warn('[wasm] fetch failed, retrying', { url, attempt: attempt + 1, reason: lastInfo.reason }, error)
        await wait(typeof retryDelayMs === 'number' ? retryDelayMs : retryDelayMs(attempt), options.signal)
        continue
      }
    }
  }

  ;(options.onFailure ?? reportAssetFailure)(lastInfo, lastError)
  const wrapped = Object.assign(new Error(options.failureMessage ?? '物理引擎资源加载失败，请检查网络后刷新重试', { cause: lastError }), {
    assetFailure: lastInfo,
  })
  throw wrapped
}

const bootstrapDelays = [300, 800, 2000, 4000] as const
function bootstrapPolicy(url: string, round: number) {
  return {
    retries: bootstrapDelays.length,
    retryDelayMs: (retry: number) => bootstrapDelays[retry],
    requestUrl(attempt: number) {
      const retry = round * (bootstrapDelays.length + 1) + attempt
      if (!retry) return url
      const [path, fragment] = url.split(/#(.*)/s)
      return `${path}${path.includes('?') ? '&' : '?'}r=${retry}${fragment === undefined ? '' : '#' + fragment}`
    },
  }
}

export async function loadRapierWasm(url: string, round = 0): Promise<ArrayBuffer> {
  return fetchValidatedWasm(url, bootstrapPolicy(url, round))
}

export interface TranscoderAssets { js: string; wasm: ArrayBuffer }

export async function verifyKtx2Transcoder(
  basePath: string,
  options: {
    fetchFn?: typeof fetch
    retries?: number
    retryDelayMs?: number
    signal?: AbortSignal
    onFailure?: AssetFailureReporter
    round?: number
    validated?: Partial<TranscoderAssets>
  } = {},
): Promise<TranscoderAssets> {
  const fetchFn = options.fetchFn ?? fetch
  const prefix = basePath.endsWith('/') ? basePath : `${basePath}/`
  const jsUrl = `${prefix}basis_transcoder.js`
  const wasmUrl = `${prefix}basis_transcoder.wasm`
  const round = options.round ?? 0
  const policy = bootstrapPolicy(jsUrl, round)
  const retries = options.retries ?? policy.retries
  const validated = options.validated ?? {}

  const checkJs = async () => {
    let lastError: unknown
    let lastInfo: AssetFetchFailure = { url: jsUrl, reason: 'unknown' }
    for (let attempt = 0; attempt <= retries; attempt++) {
      let attemptInfo: AssetFetchFailure | null = null
      let responseStatus: number | undefined
      let responseContentType: string | undefined
      try {
        const response = await fetchFn(policy.requestUrl(attempt), { credentials: 'same-origin', signal: options.signal })
        responseStatus = response.status
        responseContentType = response.headers.get('content-type') ?? ''
        if (!response.ok) {
          attemptInfo = { url: jsUrl, status: response.status, contentType: responseContentType, reason: `http-${response.status}` }
          lastInfo = attemptInfo
          throw new Error(`basis_transcoder.js HTTP ${response.status}`)
        }
        if (isHtmlContentType(responseContentType)) {
          attemptInfo = { url: jsUrl, status: response.status, contentType: responseContentType, reason: 'html-content-type' }
          lastInfo = attemptInfo
          throw new Error(`basis_transcoder.js returned HTML (${responseContentType})`)
        }
        const text = await response.text()
        const trimmed = text.trimStart()
        if (!trimmed || trimmed.startsWith('<')) {
          attemptInfo = { url: jsUrl, status: response.status, contentType: responseContentType, bytes: text.length, reason: 'html-payload' }
          lastInfo = attemptInfo
          throw new Error('basis_transcoder.js returned HTML or empty body')
        }
        return text
      } catch (error) {
        lastError = error
        if (!attemptInfo) {
          const message = error instanceof Error ? error.message : String(error ?? '')
          lastInfo = {
            url: jsUrl,
            ...(responseStatus !== undefined ? { status: responseStatus } : {}),
            ...(responseContentType !== undefined ? { contentType: responseContentType } : {}),
            reason: transportReason(message),
          }
        }
        if (options.signal?.aborted) throw error
        if (attempt >= retries) {
          ;(options.onFailure ?? reportAssetFailure)(lastInfo, error)
          throw Object.assign(new Error(`纹理转码器资源加载失败：${lastInfo.reason}`, { cause: error }), { assetFailure: lastInfo })
        }
        await wait(options.retryDelayMs ?? policy.retryDelayMs(attempt), options.signal)
      }
    }
    throw lastError
  }

  const [js, wasm] = await Promise.allSettled([
    validated.js ?? checkJs().then(text => validated.js = text),
    validated.wasm ?? fetchValidatedWasm(wasmUrl, {
      ...bootstrapPolicy(wasmUrl, round),
      failureMessage: '纹理转码器资源加载失败',
      fetchFn,
      retries,
      retryDelayMs: options.retryDelayMs ?? policy.retryDelayMs,
      signal: options.signal,
      onFailure: options.onFailure ?? reportAssetFailure,
    }).then(bytes => validated.wasm = bytes),
  ])
  if (js.status === 'rejected') throw js.reason
  if (wasm.status === 'rejected') throw wasm.reason
  return { js: js.value, wasm: wasm.value }
}
