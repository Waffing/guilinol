export type SessionMarkPass = (() => void) & {dispose?: () => void, drawStill?: () => void}
export function sessionMarkPass(_renderer: unknown, _options?: unknown): SessionMarkPass {
  return () => {}
}
