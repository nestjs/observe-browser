import * as rr from "react-router";
import { routerCases } from "./react-router.cases";

vi.mock("web-vitals/attribution", () => ({
  onLCP() {},
  onFCP() {},
  onTTFB() {},
  onINP() {},
  onCLS() {},
}));

// React Router 6 as a v6 app has it: through react-router-dom, which
// re-exports the react-router it depends on, so there is one copy of it.
vi.mock(
  "react-router",
  async () => await vi.importActual("react-router-dom-v6"),
);

it("runs on React Router 6", async () => {
  expect(
    (
      await import("react-router-dom-v6/package.json", {
        with: { type: "json" },
      })
    ).default.version,
  ).toMatch(/^6\./);

  expect(rr.createBrowserRouter).toBe(
    (await vi.importActual<typeof rr>("react-router-dom-v6"))
      .createBrowserRouter,
  );
});

routerCases(rr as never);
