import {setAssetFailureReporter, type AssetFailureReporter} from './lib/rapier-wasm'
import {captureError, reportAssetTransport} from './sentry'

export function installAssetReporter(recordFault: AssetFailureReporter) {
  setAssetFailureReporter((info, error) => {
    if (reportAssetTransport(info)) return
    recordFault(info, error)
    captureError(error instanceof Error ? error : new Error(`${info.reason} url=${info.url}`), {...info})
  })
}
