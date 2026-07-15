/**
 * The JS client, against a real API (LC_TEST_API, default localhost:8002).
 *
 * Not mocks. A mocked SDK test proves the SDK agrees with my *idea* of the API,
 * which is precisely the thing that is wrong when an SDK is broken.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { Client, ValidationError, AuthError, ServerError, optimise } from "../dist/index.js";

const baseUrl = process.env.LC_TEST_API ?? "http://localhost:8002";
const client = new Client({ baseUrl });

test("a cut list solves", async () => {
  const plan = await client.optimise({ parts: "2400x5, 1800x3", stock: 6000 });
  assert.equal(plan.barsUsed, 4);
  assert.equal(plan.optimal, true);
  assert.equal(plan.verified, true);
});

test("optimal does not mean it hit the lower bound", async () => {
  // 17,400mm is 2.9 bars of 6000, so the bound says 3 -- and you cannot cut
  // those pieces from 3 bars. 4 is the true minimum and the solver PROVES it.
  // The bound is loose, not the plan. Pinned here so the docs stay honest.
  const plan = await client.optimise({ parts: "2400x5, 1800x3", stock: 6000 });
  assert.equal(plan.optimal, true);
  assert.equal(plan.barsUsed, 4);
  assert.equal(plan.barsLowerBound, 3);
});

test("every way of writing a cut list agrees", async () => {
  const written = [
    "2400x5, 1800x3",
    ["2400x5", "1800x3"],
    [[2400, 5], [1800, 3]],
    [{ length: 2400, quantity: 5 }, { length: 1800, quantity: 3 }],
  ];
  const plans = [];
  for (const parts of written) plans.push(await client.optimise({ parts, stock: 6000 }));
  const shapes = new Set(plans.map((p) => `${p.barsUsed}/${p.waste}/${p.setups}`));
  assert.equal(shapes.size, 1, "sugar must not change the answer");
});

test("the kerf is not free", async () => {
  const loose = await client.optimise({ parts: "2400x2, 1200", stock: 6000, kerf: 0 });
  const tight = await client.optimise({ parts: "2400x2, 1200", stock: 6000, kerf: 3.2 });
  assert.equal(loose.barsUsed, 1);
  assert.equal(tight.barsUsed, 2, "a 3.2mm blade must not fit in a 0mm gap");
});

test("layouts add up to the bars used", async () => {
  const plan = await client.optimise({ parts: "2400x5, 1800x3", stock: 6000 });
  const total = plan.layouts.reduce((sum, l) => sum + l.count, 0);
  assert.equal(total, plan.barsUsed);
  assert.ok(plan.summary().includes("bars"));
});

test("offcuts get used", async () => {
  const plan = await client.optimise({
    parts: "2400x5, 1800x3",
    stock: 6000,
    offcuts: [3200, 1900, [1200, 2]],
    method: "offcuts_first",
  });
  assert.ok(plan.layouts.some((l) => l.fromOffcut));
});

test("prices only count for cheapest", async () => {
  // Prices reach the solver ONLY for method "cheapest". Any other method strips
  // them, so `balanced` can never quietly turn into a money optimiser -- and a
  // plan that never saw a price cannot report a cost.
  const balanced = await client.optimise({ parts: "2400x5, 1800x3", stock: [[6000, 20, 45.5]] });
  assert.equal(balanced.totalCost, null);

  const cheapest = await client.optimise({
    parts: "2400x5, 1800x3", stock: [[6000, 20, 45.5]], method: "cheapest",
  });
  assert.equal(cheapest.totalCost, 182);
  assert.equal(cheapest.purchases[0].count, 4);
});

test("fewest_setups does not lose on setups", async () => {
  const parts = "2400x8, 1800x6, 1200x9, 900x7, 600x5";
  const balanced = await client.optimise({ parts, stock: 6000, method: "balanced" });
  const dream = await client.optimise({ parts, stock: 6000, method: "fewest_setups" });
  assert.ok(dream.setups <= balanced.setups);
});

test("a part longer than the bar says so", async () => {
  await assert.rejects(
    () => client.optimise({ parts: "7000", stock: 6000 }),
    (error) => error instanceof ValidationError && error.message.length > 0,
  );
});

test("an unknown method is caught before the network", async () => {
  await assert.rejects(
    () => client.optimise({ parts: "2400x5", stock: 6000, method: "make_it_nice" }),
    ValidationError,
  );
});

test("a bad key is an auth error", async () => {
  const bad = new Client({ apiKey: "lk_not_a_real_key", baseUrl });
  await assert.rejects(() => bad.optimise({ parts: "2400x5", stock: 6000 }), AuthError);
});

test("an unreachable server is a server error", async () => {
  const gone = new Client({ baseUrl: "http://127.0.0.1:9", maxRetries: 0 });
  await assert.rejects(() => gone.optimise({ parts: "2400x5", stock: 6000 }), ServerError);
});

test("the README's first example actually runs", async () => {
  // the module-level optimise() points at production, so exercise the same path
  // through a client aimed at the test server -- what is being checked is that
  // the CALL SHAPE in the README is real
  const plan = await new Client({ baseUrl }).optimise({ parts: "2400x5, 1800x3", stock: 6000 });
  assert.equal(plan.barsUsed, 4);
  assert.equal(plan.optimal, true);
  assert.equal(typeof optimise, "function");
});
