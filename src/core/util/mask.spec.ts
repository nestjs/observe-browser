import { isSensitiveKey, maskUrl, shortUrl } from "./mask";

describe("isSensitiveKey (the agent's list)", () => {
  it.each([
    "password",
    "passwd",
    "pwd",
    "db_pwd",
    "token",
    "resetToken",
    "access_token",
    "refresh-token",
    "client_secret",
    "secret_value",
    "X-Amz-Signature",
    "sig",
    "jwt",
    "apiKey",
    "api_key",
    "API-KEY",
    "privateKey",
    "sessionId",
    "authorization",
    "auth",
    "x-auth",
    "credentials",
    "passwordConfirmation",
    "PASSWORDHASH",
    "password2",
    "token_1",
    "code",
    "state",
    "key",
    "cookie",
  ])("masks %s", (key) => expect(isSensitiveKey(key)).toBe(true));

  it.each([
    "page",
    "q",
    "maxTokens",
    "tokenCount",
    "author",
    "secretary",
    "orderId",
    "sort",
    "ref",
    "utm_source",
  ])("keeps %s", (key) => expect(isSensitiveKey(key)).toBe(false));
});

describe("maskUrl", () => {
  it("masks values, keeps keys and everything else as written", () => {
    expect(maskUrl("/reset?token=abc&page=2")).toBe(
      "/reset?token=%5BREDACTED%5D&page=2",
    );

    expect(maskUrl("/cb#access_token=x&expires_in=3600")).toBe(
      "/cb#access_token=%5BREDACTED%5D&expires_in=3600",
    );

    expect(maskUrl("/a;jsessionid=XYZ?x=1")).toBe(
      "/a;jsessionid=%5BREDACTED%5D?x=1",
    );

    expect(maskUrl("/oauth?code=123&state=s")).toBe(
      "/oauth?code=%5BREDACTED%5D&state=%5BREDACTED%5D",
    );
  });

  it("returns the same string when nothing is sensitive", () => {
    const url = "/orders/12?sort=desc&page=3#top";

    expect(maskUrl(url)).toBe(url);
    expect(maskUrl("/plain")).toBe("/plain");
  });

  it("reads a URL inside a value, encoded or not", () => {
    expect(maskUrl("/login?next=%2Freset%3Ftoken%3Dabc%26x%3D1")).toBe(
      "/login?next=%2Freset%3Ftoken%3D%255BREDACTED%255D%26x%3D1",
    );

    expect(maskUrl("/login?next=/reset?token=abc")).toBe(
      "/login?next=/reset?token=%5BREDACTED%5D",
    );
  });

  it("matches keys however they are encoded", () => {
    expect(maskUrl("/x?api%5Fkey=1")).toBe("/x?api%5Fkey=%5BREDACTED%5D");
  });
});

describe("shortUrl (attribution and asset URLs)", () => {
  // jsdom's page is http://localhost:3000/.
  it("sends this origin's URLs as a path, another's as origin + path, never a query", () => {
    expect(shortUrl("http://localhost:3000/assets/app.js?v=2#x")).toBe(
      "/assets/app.js",
    );

    expect(shortUrl("/img/hero.avif?w=800")).toBe("/img/hero.avif");

    expect(shortUrl("https://cdn.example.com/img/hero.avif?sig=abc")).toBe(
      "https://cdn.example.com/img/hero.avif",
    );

    expect(shortUrl("https://localhost:3000/a.js")).toBe(
      "https://localhost:3000/a.js",
    );
  });

  it("masks a path's ; parameters and stays within 512 characters", () => {
    expect(shortUrl("http://localhost:3000/app.js;jsessionid=ABC")).toBe(
      "/app.js;jsessionid=%5BREDACTED%5D",
    );

    expect(
      shortUrl(`https://cdn.example.com/${"a".repeat(600)}.js`),
    ).toHaveLength(512);
  });

  it("sends nothing for an empty or non-http(s) URL", () => {
    for (const url of [
      undefined,
      "",
      "data:image/png;base64,iVBORw0KGgo=",
      "blob:http://localhost:3000/1f2e",
      "chrome-extension://abc/x.js",
    ]) {
      expect(shortUrl(url)).toBeUndefined();
    }
  });
});
