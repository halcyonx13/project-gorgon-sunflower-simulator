/* Checks on the model that can be worked out by hand. Run: node model.test.js */
const assert = require("node:assert/strict");
const M = require("./model.js");

const near = (actual, expected, tolerance, what) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: got ${actual}, expected ${expected}`);

const base = {
  goal: 17500, current: 1370, readingDate: "2026-12-23", endDate: "2027-01-06",
  avgPlayers: 245, drevaShare: 0.6, participation: 0.1, hoursPerPlayer: 3,
  farmersLinked: false, farmerFraction: 0, farmersFixed: 1.5, seedRate: 0.3, farmSpots: 12, seedStock: 0,
  gardenersLinked: false, gardenerFraction: 0, gardenerShareFixed: 0.015, gardenerOverride: null,
  gardenHours: 1, potionShare: 1, gapSeconds: 45, plots: 3,
  displayChance: 0.25, musicians: 1.5, musicStrength: 1, stacking: "add", seasonDate: "", donatedShare: 1,
  turnoutSigma: 0, dailySigma: 0,
};
const run = (changes = {}) => M.run({ ...base, ...changes });

const tests = {
  "music odds match the published cotton figures at 150 s"() {
    for (const [n, chance] of [[0, 0], [1, 0.12], [3, 0.30], [12, 0.57]]) near(M.musicChance(n, 1, 150), chance, 1e-12, `${n} musicians`);
  },
  "more musicians never lowers the chance"() {
    for (let m = 0; m < 12; m += 0.1) assert.ok(M.musicChance(m + 0.1, 1, 255) >= M.musicChance(m, 1, 255));
  },
  "harvest combinations"() {
    near(M.harvestPerSeed(0.25, 0.2, "add"), 1.45, 1e-12, "add");
    near(M.harvestPerSeed(0.25, 0.2, "multiply"), 1.5, 1e-12, "multiply");
    near(M.harvestPerSeed(0.25, 0.2, "single"), 1.4, 1e-12, "single");
  },
  "14 days from 23 December, and the weekly profile is complete"() {
    assert.equal(run().derived.days, 14);
    assert.equal(M.WEEK_PROFILE.length, 168);
    near(M.PROFILE_MEAN, 244.87, 0.01, "profile mean");
  },
  "seeds found = farmers x rate x minutes"() {
    near(run().summary.seedsFound, 1.5 * 0.3 * 14 * 1440, 1e-6, "seeds");
  },
  "gardener capacity: 3 plots, 5 minute cycle = 36 seeds an hour"() {
    near(run().derived.seedsPerGardenerHour, 36, 1e-9, "rate");
    near(run().derived.gardeners, 0.015 * 245 * 8, 1e-9, "gardeners");
    // 5 gardeners x 1 h x 36 x 14 days, minus the first hour, when no seeds exist yet
    const { summary } = run({ gardenerOverride: 5 });
    near(summary.seedsPlanted, 5 * 36 * 14, 12, "planted");
    assert.equal(summary.limit, "growing");
  },
  "every seed is planted or left over, and every planted seed is harvested"() {
    const { summary: s, derived: d } = run({ seedStock: 500 });
    near(s.seedsFound + 500, s.seedsPlanted + s.seedsLeft, 1e-6, "seeds balance");
    near(s.final.p50, 1370 + s.seedsPlanted * d.perSeed, 1e-6, "total");
  },
  "Gardenmaster saves 10 seconds and blends in proportion"() {
    near(run({ potionShare: 0 }).derived.growSeconds, 265, 1e-9, "none");
    near(run({ potionShare: 0.5 }).derived.growSeconds, 260, 1e-9, "half");
    near(run({ potionShare: 1 }).derived.growSeconds, 255, 1e-9, "all");
  },
  "a season day adds one sunflower per seed planted that day"() {
    const plain = run().summary, season = run({ seasonDate: "2026-12-30" }).summary;
    // 27 seeds an hour x how busy each hour is. The season runs 05:00 Wed to 05:00 Thu,
    // and seeds are planted the hour after they are found, so count hours 4 to 27.
    let expected = 0;
    for (let h = 4; h < 28; h++) expected += 27 * M.WEEK_PROFILE[3 * 24 + h] / M.PROFILE_MEAN;
    near(season.final.p50 - plain.final.p50, expected, 1e-6, "one day of seeds");
    near(run({ seasonDate: "2027-02-01" }).summary.final.p50, plain.final.p50, 1e-9, "outside the event");
  },
  "linked farmers and gardeners scale with participation; fixed ones don't until capped"() {
    const linked = { farmersLinked: true, farmerFraction: 0.1, gardenersLinked: true, gardenerFraction: 0.25 };
    const low = run({ ...linked, participation: 0.1 }).derived, high = run({ ...linked, participation: 0.2 }).derived;
    near(high.farmers / low.farmers, 2, 1e-9, "farmers");
    near(high.gardeners / low.gardeners, 2, 1e-9, "gardeners");
    assert.equal(run({ participation: 0.2 }).derived.farmers, 1.5);
    near(run({ participation: 0.005 }).derived.farmers, 245 * 0.6 * 0.005, 1e-9, "capped farmers");
    near(run({ participation: 0.01 }).derived.gardenerShare, 0.006, 1e-9, "capped gardeners");
  },
  "using the 'needed' farmers just reaches the goal"() {
    const needed = run().summary.farmersNeeded;
    const s = run({ farmersFixed: needed, gardenerOverride: 1000 }).summary;
    near(s.final.p50, 17500, 17500 * 0.005, "final total");
  },
  "uncertainty spreads the results without moving the typical one"() {
    const calm = run({ gardenerOverride: 1000 }).summary.final;
    for (const c of [{ turnoutSigma: 1 }, { dailySigma: 0.5 }]) {
      const wild = run({ gardenerOverride: 1000, farmSpots: 1000, ...c }).summary.final;
      near(wild.p50, calm.p50, calm.p50 * 0.015, "typical total");
      assert.ok(wild.p90 > calm.p90 * 1.05 && wild.p10 < calm.p10 * 0.95, "range widens");
    }
  },
  "nobody online, nobody taking part, no days, goal already met"() {
    for (const c of [{ participation: 0 }, { drevaShare: 0 }, { seedRate: 0 }, { gardenHours: 0 }]) {
      assert.equal(run(c).summary.final.p50, 1370);
      assert.equal(run(c).summary.chance, 0);
    }
    assert.equal(run({ endDate: "2026-12-23" }).summary.final.p50, 1370);
    assert.equal(run({ endDate: "" }).derived.datesValid, false);
    const met = run({ current: 18000, seedRate: 0 }).summary;
    assert.equal(met.chance, 1);
    assert.equal(met.farmersNeeded, 0);
  },
};

let failed = 0;
for (const [name, test] of Object.entries(tests)) {
  try { test(); console.log(`ok    ${name}`); }
  catch (e) { failed++; console.log(`FAIL  ${name}\n      ${e.message}`); }
}
console.log(failed ? `${failed} failed` : `all ${Object.keys(tests).length} passed`);
process.exitCode = failed ? 1 : 0;
