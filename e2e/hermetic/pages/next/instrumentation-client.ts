/**
 * Next runs this before the app hydrates: where its docs, and this
 * package's, start the SDK. The options are the test's, set on the window
 * before any script of the page.
 */
import { initObserve, observe, type ObserveOptions } from "@nestjs/observe-browser/next";

const cfg: { publicKey: string; endpoint: string; options: Partial<ObserveOptions> } = (window as any).__E2E__;
initObserve({ publicKey: cfg.publicKey, endpoint: cfg.endpoint, ...cfg.options });
(window as any).e2e = { observe };
(window as any).__e2eReady = true;
