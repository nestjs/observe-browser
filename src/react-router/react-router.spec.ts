import * as rr from "react-router";
import { routerCases } from "./react-router.cases";
import { matchesTemplate, nestedTemplate, pathTemplate } from "./template";

vi.mock("web-vitals/attribution", () => ({
  onLCP() {},
  onFCP() {},
  onTTFB() {},
  onINP() {},
  onCLS() {},
}));

it("runs on React Router 8", async () => {
  expect(
    (await import("react-router/package.json", { with: { type: "json" } }))
      .default.version,
  ).toMatch(/^8\./);
});

routerCases(rr as never);

describe("matchesTemplate", () => {
  const m = (...matches: [string, Record<string, string | undefined>][]) =>
    matches.map(([pathname, params]) => ({ pathname, params }));

  it.each([
    [
      "one param",
      m(["/", {}], ["/orders/8812", { id: "8812" }]),
      "/orders/8812",
      "/orders/:id",
    ],
    // Each match carries the whole branch's params, as React Router's do.
    [
      "a param per level",
      m(
        ["/", { id: "12", itemId: "12" }],
        ["/orders/12", { id: "12", itemId: "12" }],
        ["/orders/12/items/12", { id: "12", itemId: "12" }],
      ),
      "/orders/12/items/12",
      "/orders/:id/items/:itemId",
    ],
    [
      "two in one route, the same value",
      m(["/shop/7/items/7", { shopId: "7", itemId: "7" }]),
      "/shop/7/items/7",
      "/shop/:shopId/items/:itemId",
    ],
    [
      "a value that is also a static segment",
      m(["/new", {}], ["/new/users/new", { id: "new" }]),
      "/new/users/new",
      "/new/users/:id",
    ],
    [
      "an encoded value",
      m(["/tags/caf%C3%A9", { tag: "café" }]),
      "/tags/caf%C3%A9",
      "/tags/:tag",
    ],
    [
      "a splat",
      m(["/", {}], ["/files/a/b/c", { "*": "a/b/c" }]),
      "/files/a/b/c",
      "/files/:splat*",
    ],
    ["an empty splat", m(["/files", { "*": "" }]), "/files", "/files/:splat*"],
    [
      "a param before a splat",
      m(["/u/9/docs/x/y", { id: "9", "*": "x/y" }]),
      "/u/9/docs/x/y",
      "/u/:id/docs/:splat*",
    ],
    [
      "a splat whose segments equal a param's",
      m(["/u/x/docs/x", { id: "x", "*": "x" }]),
      "/u/x/docs/x",
      "/u/:id/docs/:splat*",
    ],
    [
      "an optional param left out",
      m(["/orders", { lang: undefined }]),
      "/orders",
      "/orders",
    ],
    [
      "index and layout routes",
      m(["/", {}], ["/", {}], ["/about", {}], ["/about", {}]),
      "/about",
      "/about",
    ],
    [
      "a trailing slash",
      m(["/orders/8812/", { id: "8812" }]),
      "/orders/8812/",
      "/orders/:id",
    ],
    ["the root", m(["/", {}]), "/", "/"],
  ])("%s", (_, matches, pathname, template) => {
    expect(matchesTemplate(matches, pathname)).toBe(template);
  });

  it("is undefined when no route matched the whole path", () => {
    expect(matchesTemplate(m(["", {}]), "/nope")).toBeUndefined();
    expect(matchesTemplate(m(["/", {}]), "/nope")).toBeUndefined();
    expect(matchesTemplate([], "/")).toBeUndefined();
  });
});

describe("pathTemplate", () => {
  const m = (...paths: (string | undefined)[]) =>
    paths.map((path) => ({ route: { path } }));

  it.each([
    [m("/", "orders", ":id"), "/orders/:id"],
    [m(undefined, "shop/", "cart"), "/shop/cart"],
    [m("/app", "/admin", "users"), "/admin/users"],
    [m("/", "files/*"), "/files/:splat*"],
    [m("*"), "/:splat*"],
    [m("/", ":lang?", "about"), "/:lang?/about"],
    [m("/", undefined), "/"],
    [[], "/"],
  ])("%j is %s", (matches, template) =>
    expect(pathTemplate(matches)).toBe(template),
  );

  it.each([
    ["/settings/:splat*", "/profile/:tab", "/settings/profile/:tab"],
    ["/settings/:splat*", "/", "/settings"],
    ["/:splat*", "/", "/"],
    ["/:splat*", "/a", "/a"],
  ])("descendant routes under %s: %s is %s", (parent, own, template) =>
    expect(nestedTemplate(parent, own)).toBe(template),
  );
});
