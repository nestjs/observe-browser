import { foldPath, matches } from "./fold";

it.each([
  ["/orders/8812", "/orders/:id"],
  [
    "/orders/0192f3a1-7c4e-7b21-9a3d-5f0e2c8b1a44/items/3",
    "/orders/:id/items/:id",
  ],
  ["/users/507f1f77bcf86cd799439011", "/users/:id"],
  ["/files/01HZX3K8Q9V7M2N4P6R8S0T2W4", "/files/:id"],
  ["/assets/5f0e2c8b1a440001", "/assets/:id"],
  ["/blog/how-we-ship-2026", "/blog/how-we-ship-2026"],
  ["/settings/notifications", "/settings/notifications"],
  ["/deadbeefdeadbeef", "/deadbeefdeadbeef"],
  ["/", "/"],
  // A session in a path parameter is never part of the template.
  ["/api/orders/8812;jsessionid=0F3A9C77B2D1", "/api/orders/:id"],
  ["/cart;jsessionid=abc/checkout;step=2", "/cart/checkout"],
])("folds %s to %s", (path, template) => expect(foldPath(path)).toBe(template));

it("matches substrings and RegExps, global ones included", () => {
  const global = /api\.example\.com/g;

  expect(matches(["api.example.com"], "https://api.example.com/x")).toBe(true);
  expect(matches([global], "https://api.example.com/x")).toBe(true);
  expect(matches([global], "https://api.example.com/x")).toBe(true);
  expect(matches([/^https:\/\/cdn\./], "https://api.example.com")).toBe(false);
  expect(matches(undefined, "x")).toBe(false);
});
