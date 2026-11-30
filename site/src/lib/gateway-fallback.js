// Moves an image or video that fails to load from an IPFS gateway to the next one (see ipfsGateways in config.js).
// Error events do not bubble, so one listener in the capture phase covers every page.
import { nextGatewayUrl } from "./util.js";

if (typeof document !== "undefined") {
  document.addEventListener("error", (event) => {
    const el = event.target;
    if (!(el instanceof HTMLImageElement || el instanceof HTMLVideoElement || el instanceof HTMLSourceElement)) return;
    const next = nextGatewayUrl(el.currentSrc || el.src);
    if (next) el.src = next;
  }, true);
}
