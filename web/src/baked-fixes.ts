// World data fixes already baked into the loaded pack (manifest.bakedFixes, written by pipeline/fixes.py).
// A runtime patch that is being moved into the pipeline skips itself when its name is listed, so the pack and
// the client can ship in either order. See docs/landmark-pipeline.md「世界数据修补」.
let baked: ReadonlySet<string> = new Set()

export function setBakedFixes(names: readonly string[] | undefined) {
  baked = new Set(names ?? [])
}

export const bakedFix = (name: string) => baked.has(name)


/** The list as sent to the street worker, which keeps its own copy of this module. */
export const bakedFixList = () => [...baked]
