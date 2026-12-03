import { loadRapierWasm as fetchWasm } from '../lib/rapier-wasm'
import { waitForAssetRetry } from './gl-lost'

export async function loadRapierWasm(url: string): Promise<ArrayBuffer> {
  for (let round = 0; ; round++) {
    try {
      return await fetchWasm(url, round)
    } catch (error) {
      if (!(error instanceof Error) || !('assetFailure' in error) || typeof document === 'undefined') throw error
      await waitForAssetRetry('physics')
    }
  }
}
