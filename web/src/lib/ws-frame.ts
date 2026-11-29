// Safe WebSocket JSON frame parser guarding against truncated/corrupted proxy frames.

// WHATWG WebSocket client close() permits only 1000 or 3000-4999 (1002 throws InvalidAccessError).
export const WS_MALFORMED_CLOSE_CODE = 4002

export function isValidClientCloseCode(code: number): boolean {
  return Number.isInteger(code) && (code === 1000 || (code >= 3000 && code <= 4999))
}

export type WsFrameParseResult =
  | { ok: true; msg: Record<string, unknown> & { t: string } }
  | { ok: false; reason: string; snippet: string }

function sanitizeSnippet(raw: string): string {
  return raw
    .slice(0, 80)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
}

export function parseWsFrame(data: unknown): WsFrameParseResult {
  if (typeof data !== 'string') {
    return {
      ok: false,
      reason: `non-string-frame:${typeof data}`,
      snippet: '',
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(data)
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : 'invalid-json',
      snippet: sanitizeSnippet(data),
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      reason: 'non-object-json',
      snippet: sanitizeSnippet(data),
    }
  }
  const msg = parsed as Record<string, unknown>
  if (typeof msg.t !== 'string' || !msg.t) {
    return {
      ok: false,
      reason: 'missing-frame-type',
      snippet: sanitizeSnippet(data),
    }
  }
  return { ok: true, msg: msg as Record<string, unknown> & { t: string } }
}
