import {
  clockOffset,
  isUuidv7Hex,
  now,
  randomBase62,
  setClockOffset,
  spanId,
  uuidv7,
} from "./ids";

afterEach(() => setClockOffset(0));

describe("uuidv7", () => {
  it("writes the time in the first 48 bits, then version 7 and variant 10", () => {
    const ms = Date.UTC(2026, 10, 27, 9, 14, 3, 120);
    const id = uuidv7(ms);

    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );

    expect(parseInt(id.replace(/-/g, "").slice(0, 12), 16)).toBe(ms);
  });

  it("mints on the clock corrected by the server's offset", () => {
    setClockOffset(-90_000);
    expect(clockOffset()).toBe(-90_000);

    const before = Date.now() - 90_000;
    const id = uuidv7();
    const minted = parseInt(id.replace(/-/g, "").slice(0, 12), 16);

    expect(minted).toBeGreaterThanOrEqual(before);
    expect(minted).toBeLessThanOrEqual(now());
  });

  it("is unique and recognised as a UUIDv7 without its dashes", () => {
    const ids = new Set(Array.from({ length: 1000 }, () => uuidv7(1)));

    expect(ids.size).toBe(1000);
    for (const id of ids) expect(isUuidv7Hex(id.replace(/-/g, ""))).toBe(true);
    expect(isUuidv7Hex("4bf92f3577b34da6a3ce929d0e0e4736")).toBe(false);
    expect(isUuidv7Hex("0192f3a17c4e6b219a3d5f0e2c8b1a44")).toBe(false);
    expect(isUuidv7Hex("0192f3a17c4e7b21ca3d5f0e2c8b1a44")).toBe(false);
  });
});

it("spanId is 16 lowercase hex digits", () => {
  for (let i = 0; i < 100; i++)
    expect(spanId()).toMatch(/^(?!0{16})[0-9a-f]{16}$/);
});

it("randomBase62 is the length asked for", () => {
  expect(randomBase62(16)).toMatch(/^[0-9A-Za-z]{16}$/);
});
