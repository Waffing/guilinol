export type ViewportSize = {width: number; height: number; zoom: number}

/** Resize only when the rendered size no longer matches the page; returns whether it resized. */
export function createViewportSync(io: {
  size(): ViewportSize
  applied(): {x: number; y: number}
  resize(): void
}) {
  return {
    sync() {
      const {width, height, zoom} = io.size()
      // Backgrounded pages can report zero, and iOS shrinks innerWidth during pinch zoom.
      if (!(width > 0 && height > 0) || Math.abs(zoom - 1) > 0.01) return false
      const applied = io.applied()
      if (applied.x === width && applied.y === height) return false
      io.resize()
      return true
    },
  }
}
