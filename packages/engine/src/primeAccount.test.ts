import assert from "node:assert/strict";
import { test } from "node:test";
import type { StoredUserLedger } from "./accountStore.js";
import { createDefaultCollateralBalances } from "./credit.js";
import { createEmptyPositions } from "./margin.js";
import { primeCredit, primeMargin } from "./primeAccount.js";

const marks = { SOL: 60, BTC: 47_000, ETH: 1_400 };

function ledger(): StoredUserLedger {
  return {
    owner: "t",
    collateralUsd: 10_000,
    collateralBalances: { ...createDefaultCollateralBalances(10_000), JitoSOL: 0, SOL: 0, BTC: 0, ETH: 0 },
    borrowedUsdc: 0,
    realizedPnlUsd: 0,
    pacificaNonce: 0,
    positions: createEmptyPositions(),
    recentReceipts: [],
  };
}

function borrow(l: StoredUserLedger, amt: number) {
  l.borrowedUsdc = (l.borrowedUsdc ?? 0) + amt;
  l.collateralUsd += amt;
}

test("borrowing never creates equity", () => {
  const l = ledger();
  const before = primeMargin(l, marks).equityUsd;
  borrow(l, 5_000);
  assert.equal(primeMargin(l, marks).equityUsd, before);
});

test("repeated max borrows converge instead of compounding", () => {
  const l = ledger();
  let total = 0;
  for (let i = 0; i < 10; i++) {
    const avail = primeCredit(l, marks).availableCreditUsd;
    borrow(l, avail);
    total += avail;
  }
  // own collateral is $10k; the credit line must stay below it
  assert.ok(total <= 10_000, `borrowed ${total}`);
  assert.equal(primeMargin(l, marks).equityUsd, 10_000);
});

test("non-USDC collateral counts toward margin at its LTV", () => {
  const l = ledger();
  l.collateralBalances!.SOL = 100; // $6,000 at 80% LTV = $4,800
  assert.equal(primeMargin(l, marks).equityUsd, 14_800);
});
