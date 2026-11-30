"use client";

import { useEffect, useState } from "react";

/** Fetches the order from the backend as it mounts: a request of this page's own view. */
export function OrderData({ orderId }: { orderId: string }) {
  const [status, setStatus] = useState("loading");
  useEffect(() => {
    let mounted = true;
    fetch(`${(window as any).__E2E__.api}/api/orders/${orderId}`).then(
      (res) => mounted && setStatus(`loaded ${res.status}`),
      () => mounted && setStatus("failed"),
    );
    return () => {
      mounted = false;
    };
  }, [orderId]);
  return (
    <p id="order" data-status={status}>
      {status}
    </p>
  );
}
