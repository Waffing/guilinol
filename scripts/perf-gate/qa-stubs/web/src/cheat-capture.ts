export type CaptureClientContext = Record<string, unknown>
export type CheatCapturePacket = {id: string, token: string}
export async function triggerCheatCapture(_packet: CheatCapturePacket, _context: () => CaptureClientContext) {}
