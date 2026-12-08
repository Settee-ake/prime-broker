import assert from "node:assert/strict";
import test from "node:test";
import { compositeCandles, parseBackpackTime } from "./feeds/klines.js";

const c = (time: number, o: number, h: number, l: number, cl: number, v: number) => ({
  time, open: o, high: h, low: l, close: cl, volume: v,
});

test("composite klines volume-weight overlapping venue candles", () => {
  const out = compositeCandles(
    [[c(0, 100, 101, 99, 100, 3)], [c(0, 104, 105, 103, 104, 1)]],
    60_000,
    10
  );
  assert.equal(out.length, 1);
  assert.ok(Math.abs(out[0].close - 101) < 1e-9);
  assert.equal(out[0].volume, 4);
});

test("composite klines fill empty buckets with flat candles", () => {
  const out = compositeCandles([[c(0, 10, 11, 9, 10.5, 1), c(180_000, 11, 12, 10, 11, 1)]], 60_000, 10);
  assert.deepEqual(out.map((x) => x.time), [0, 60_000, 120_000, 180_000]);
  assert.equal(out[1].open, 10.5);
  assert.equal(out[1].close, 10.5);
  assert.equal(out[1].volume, 0);
});

test("composite klines keep the newest `limit` candles", () => {
  const rows = Array.from({ length: 5 }, (_, i) => c(i * 60_000, 1, 1, 1, 1, 1));
  assert.deepEqual(compositeCandles([rows], 60_000, 2).map((x) => x.time), [180_000, 240_000]);
});

test("Backpack UTC bucket starts parse to epoch ms", () => {
  assert.equal(parseBackpackTime("2026-12-08 18:20:00"), Date.UTC(2026, 11, 8, 18, 20));
});
