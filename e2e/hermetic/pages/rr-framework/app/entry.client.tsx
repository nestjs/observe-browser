/**
 * Framework mode's client entry (`react-router reveal entry.client`), as an
 * app wires the SDK into it: `observe.init` before hydrating, and React's
 * root error handlers on `hydrateRoot`.
 */
import { observe, type ObserveOptions } from "@nestjs/observe-browser";
import { observeRootErrorHandlers } from "@nestjs/observe-browser/react";
import { startTransition, StrictMode } from "react";
import { hydrateRoot } from "react-dom/client";
import { HydratedRouter } from "react-router/dom";

const cfg: { publicKey: string; endpoint: string; options: Partial<ObserveOptions> } = (window as any).__E2E__;
observe.init({ publicKey: cfg.publicKey, endpoint: cfg.endpoint, ...cfg.options });
(window as any).e2e = { observe };
(window as any).__e2eReady = true;

startTransition(() => {
  hydrateRoot(
    document,
    <StrictMode>
      <HydratedRouter />
    </StrictMode>,
    observeRootErrorHandlers(),
  );
});
