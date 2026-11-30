import * as rr from "react-router";
import { routerCases } from "./react-router.cases";

vi.mock("web-vitals/attribution", () => ({
  onLCP() {},
  onFCP() {},
  onTTFB() {},
  onINP() {},
  onCLS() {},
}));

// React Router 7, for the adapter and the routers the cases build alike.
vi.mock("react-router", async () => await vi.importActual("react-router-v7"));

it("runs on React Router 7", async () => {
  expect(
    (await import("react-router-v7/package.json", { with: { type: "json" } }))
      .default.version,
  ).toMatch(/^7\./);

  expect(rr.createBrowserRouter).toBe(
    (await vi.importActual<typeof rr>("react-router-v7")).createBrowserRouter,
  );
});

routerCases(rr as never);
