// The 2 m road masks cover the whole map: 23.6 MB + 5.9 MB as flat arrays, held for the whole session
// (IDOK-481). Most 4 KB pages are entirely empty, so only the mixed ones keep their own copy.
const PAGE_BITS = 12
const PAGE = 1 << PAGE_BITS

export function pagedBits(bytes: Uint8Array) {
  const pages: (Uint8Array | null)[] = []
  for (let at = 0; at < bytes.length; at += PAGE) {
    const page = bytes.subarray(at, at + PAGE)
    // slice() copies, so the caller's flat array can be collected.
    pages.push(page.some(value => value !== 0) ? page.slice() : null)
  }
  return {
    has(index: number) {
      const at = index >> 3
      const page = pages[at >> PAGE_BITS]
      return !!page && !!(page[at & (PAGE - 1)] & (128 >> (index & 7)))
    },
    get bytes() { return pages.reduce((sum, page) => sum + (page?.byteLength ?? 0), 0) },
  }
}
