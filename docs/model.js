/*
 * SUNFLOWER EVENT MODEL
 * =====================
 * All of the maths lives in this file. It does no drawing and reads no controls,
 * so it can be checked on its own (see model.test.js).
 *
 * The chain, in order:
 *
 *   players online -> participants -> farmers   -> seeds found
 *                                  -> gardeners -> seeds planted -> sunflowers donated
 *
 *   derive(p)    turns the control settings `p` into rates and head-counts.
 *   simulate(d)  steps through the event one hour at a time, many times over.
 *   run(p)       does both and adds the summary figures shown on the page.
 *
 * UNITS: fractions are 0-1 (0.25 = 25%). Rates say what they are per.
 * TIME:  every date is treated as 00:00 UTC, matching the SteamDB timestamps.
 */
(function (root) {
  "use strict";

  // ---------------------------------------------------------------------------
  // Fixed game facts
  // ---------------------------------------------------------------------------

  const GROW_SECONDS = 4 * 60 + 25;         // Sunflower growth time, no potion
  const GARDENMASTER_SAVES_SECONDS = 10;    // Gardenmaster Potion
  const MUSIC_ROLL_SECONDS = 5;             // a plant rolls for its music bonus every 5 s

  /*
   * Music odds published by the developer in 2015, for a cotton plant hearing
   * music for its whole growth (150 s = 30 rolls):
   *    1 musician 12% | 3 musicians (one per instrument family) 30% | 12 musicians 57%
   */
  const COTTON_ROLLS = 150 / MUSIC_ROLL_SECONDS;
  const MUSIC_REFERENCE = [
    { musicians: 0, chance: 0 },
    { musicians: 1, chance: 0.12 },
    { musicians: 3, chance: 0.30 },
    { musicians: 12, chance: 0.57 },
  ];

  const HOUR_MS = 3600 * 1000;
  const DAY_MS = 24 * HOUR_MS;
  const SEASON_START_UTC_HOUR = 5;          // seasons change at midnight EST = 05:00 UTC

  /*
   * Mean players online on both servers for each hour of the week, from the last
   * 7 days of steamdb_chart_342940.csv (15 Dec 23:00 to 22 Dec 22:50, 2026).
   * Index 0 is Sunday 00:00 UTC. Only the SHAPE is used (busy vs quiet hours);
   * the level comes from the "average players online" control.
   */
  const WEEK_PROFILE = [
    /* Sun */ 340.5, 322.7, 302, 288.8, 276.5, 242.8, 207.3, 190.8, 172.2, 179.3, 185.3, 193.5, 206.2, 225.7, 255.2, 295, 324.5, 348.5, 354.3, 380.3, 362, 370.2, 367.7, 349,
    /* Mon */ 342.2, 322.3, 287, 282, 258.3, 216.5, 186.8, 159.2, 150.8, 156.2, 158.7, 160.3, 174.7, 179.3, 203, 225.2, 250.8, 259.7, 277.5, 288.8, 301.8, 298, 300.2, 311,
    /* Tue */ 312.8, 307.8, 298.7, 282.8, 245.5, 211.8, 180.5, 155.7, 134, 128.3, 138, 159.7, 173.3, 191.7, 211.7, 233.3, 265, 266.8, 263, 278.8, 304, 297.5, 279.3, 281,
    /* Wed */ 292.7, 287.3, 288.8, 279.5, 256.5, 213.2, 173.8, 137.8, 126, 125.7, 131.2, 142, 166, 174.5, 179.8, 197.2, 231.5, 245.2, 232.8, 254.8, 253.7, 86.5, 191.3, 279,
    /* Thu */ 286.7, 300.8, 307.5, 294.8, 264.2, 228, 195.7, 166.7, 148.8, 146.8, 137, 138.3, 161.5, 189.5, 208.8, 244.8, 255, 253.3, 266.3, 279.8, 299.3, 212.8, 216.5, 285,
    /* Fri */ 294.3, 305.7, 314.2, 275.8, 254, 223, 160.5, 163.8, 162.5, 161.2, 163.2, 163.3, 166.3, 177.8, 198.3, 232, 256.8, 274.3, 281.8, 307.8, 312.5, 322.2, 327.8, 324.2,
    /* Sat */ 329, 329.7, 329.8, 310.7, 294.7, 273.5, 237.7, 201.8, 182.7, 181.7, 191.5, 196.5, 206, 224, 249.8, 277.5, 307.7, 324.5, 337.2, 385, 368, 358.2, 348, 342.8,
  ];
  const PROFILE_MEAN = WEEK_PROFILE.reduce((a, b) => a + b, 0) / WEEK_PROFILE.length;

  const RUNS = 2000;                        // simulated events per update
  const MAX_DAYS = 90;

  // ---------------------------------------------------------------------------
  // Growing and harvest bonuses
  // ---------------------------------------------------------------------------

  /*
   * Chance that one plant earns its music bonus before it is grown.
   *
   * 1. Turn each published chance into a "hazard" per roll. If every roll has the
   *    same chance, P(at least one success in n rolls) = 1 - exp(-hazard * n),
   *    so hazard = -ln(1 - P) / n.
   * 2. Draw straight lines between the published points to cover any number of
   *    musicians, including fractions.
   * 3. Scale by `strength`, because instrument skill now goes above the level 10
   *    cap the figures were based on, and nobody has published the effect.
   * 4. Apply it to the number of rolls a sunflower gets.
   */
  function musicChance(musicians, strength, growSeconds) {
    const hazardOf = (chance) => -Math.log(1 - chance) / COTTON_ROLLS;
    const m = Math.min(Math.max(musicians, 0), 12);

    let i = 1;
    while (m > MUSIC_REFERENCE[i].musicians) i++;
    const lo = MUSIC_REFERENCE[i - 1];
    const hi = MUSIC_REFERENCE[i];
    const t = (m - lo.musicians) / (hi.musicians - lo.musicians);
    const hazard = hazardOf(lo.chance) + t * (hazardOf(hi.chance) - hazardOf(lo.chance));

    const rolls = growSeconds / MUSIC_ROLL_SECONDS;
    return 1 - Math.exp(-hazard * strength * rolls);
  }

  /*
   * Average sunflowers from one seed, before any growing season.
   * How the two bonuses combine in game is unconfirmed, so all three are offered:
   *   add       each can give its own +1:           1 + d + m
   *   multiply  the display can double music's +1:  (1 + d)(1 + m)
   *   single    only one +1 per plant:              1 + P(d or m)
   */
  function harvestPerSeed(displayChance, music, stacking) {
    if (stacking === "multiply") return (1 + displayChance) * (1 + music);
    if (stacking === "single") return 1 + (1 - (1 - displayChance) * (1 - music));
    return 1 + displayChance + music;
  }

  // ---------------------------------------------------------------------------
  // Settings -> rates and head-counts
  // ---------------------------------------------------------------------------

  /** "2026-12-23" -> milliseconds at 00:00 UTC, or NaN if blank or invalid. */
  function parseDate(text) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text || "");
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : NaN;
  }

  function derive(p) {
    const d = { goal: p.goal, current: p.current };

    // --- Time ---
    d.startMs = parseDate(p.readingDate);
    d.endMs = parseDate(p.endDate);
    const rawDays = Math.round((d.endMs - d.startMs) / DAY_MS);
    d.datesValid = Number.isFinite(rawDays);
    d.days = d.datesValid ? Math.min(Math.max(rawDays, 0), MAX_DAYS) : 0;
    d.daysCapped = d.datesValid && rawDays > MAX_DAYS;
    d.hours = d.days * 24;

    // --- Players ---
    // `avgPlayers` is the average number ONLINE AT ONE MOMENT, both servers.
    d.drevaOnline = p.avgPlayers * p.drevaShare;
    d.participantsOnline = d.drevaOnline * p.participation;

    // Percentages of "all players" need a head-count of different people. If each
    // person is online for H hours a day, then people per day = average online * 24 / H.
    d.uniquePlayers = p.avgPlayers * 24 / p.hoursPerPlayer;
    // Largest possible share of all players who are on Dreva AND taking part.
    d.participantShare = p.drevaShare * p.participation;
    d.participantsUnique = d.uniquePlayers * d.participantShare;

    // --- Farmers (average farming at any one moment) ---
    // Linked: a fixed fraction of participants online, so it follows participation.
    // Fixed:  the number typed, but never more than the participants online.
    d.farmers = p.farmersLinked
      ? p.farmerFraction * d.participantsOnline
      : Math.min(p.farmersFixed, d.participantsOnline);
    d.farmersCapped = !p.farmersLinked && p.farmersFixed > d.participantsOnline + 1e-9;

    d.seedRate = p.seedRate;                               // per farmer per minute
    d.seedsPerMinute = d.farmers * p.seedRate;             // all farmers together
    d.farmSpots = p.farmSpots;

    // --- Level 95 gardeners (a head-count, not a number online) ---
    // The slider is a share of ALL players on both servers. It is a subset of
    // "on Dreva and taking part", so it can never exceed that share.
    d.gardenerShare = p.gardenersLinked
      ? p.gardenerFraction * d.participantShare
      : Math.min(p.gardenerShareFixed, d.participantShare);
    d.gardenersCapped = !p.gardenersLinked && p.gardenerShareFixed > d.participantShare + 1e-9;
    d.gardenerOverride = p.gardenerOverride !== null;
    d.gardeners = d.gardenerOverride ? p.gardenerOverride : d.gardenerShare * d.uniquePlayers;
    d.gardenHours = p.gardenHours;
    // Average number gardening at any one moment.
    d.gardenersAtWork = d.gardeners * p.gardenHours / 24;

    // --- Growing speed ---
    // One cycle = growth time + the gap to water, harvest and replant.
    // `potionShare` is the share of plantings made with the Gardenmaster buff.
    const growPlain = GROW_SECONDS;
    const growPotion = GROW_SECONDS - GARDENMASTER_SAVES_SECONDS;
    const blend = (withPotion, without) => p.potionShare * withPotion + (1 - p.potionShare) * without;
    d.growSeconds = blend(growPotion, growPlain);
    d.cycleSeconds = d.growSeconds + p.gapSeconds;
    d.seedsPerGardenerHour = p.plots * 3600 / d.cycleSeconds;

    // --- Harvest ---
    d.musicChance = blend(
      musicChance(p.musicians, p.musicStrength, growPotion),
      musicChance(p.musicians, p.musicStrength, growPlain));
    d.displayChance = p.displayChance;
    d.perSeed = harvestPerSeed(p.displayChance, d.musicChance, p.stacking);
    d.donatedShare = p.donatedShare;
    d.seedStock = p.seedStock;

    // --- Optional one-day Sunflower season: a guaranteed +1 on each harvest ---
    d.seasonStartMs = parseDate(p.seasonDate) + SEASON_START_UTC_HOUR * HOUR_MS;  // NaN if blank

    // --- Uncertainty ---
    d.turnoutSigma = p.turnoutSigma;
    d.dailySigma = p.dailySigma;
    return d;
  }

  // ---------------------------------------------------------------------------
  // Random draws
  // ---------------------------------------------------------------------------

  /** Small seeded generator (mulberry32), uniform on [0, 1). */
  function seededRandom(seed) {
    return function () {
      seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /*
   * Standard normal draws, made ONCE and reused for every update. Reusing them
   * means the chart only moves when a control moves, never from fresh noise.
   *
   * Turnout matters far more than anything else, so its values are spread evenly
   * rather than left to luck: sort a large sample, then take one value from the
   * middle of each of RUNS equal slices. That gives a near-perfect bell curve.
   */
  const DRAWS = (function () {
    const random = seededRandom(342940);
    const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    const perSlice = 100;
    const sample = new Float64Array(RUNS * perSlice).map(normal).sort();
    const turnout = new Float64Array(RUNS).map((_, r) => sample[r * perSlice + perSlice / 2]);
    const daily = new Float64Array(RUNS * MAX_DAYS).map(normal);
    return { turnout, daily };
  })();

  // ---------------------------------------------------------------------------
  // Hour-by-hour simulation
  // ---------------------------------------------------------------------------

  /*
   * Plays out one event and returns its totals. `activityOn(day)` multiplies the
   * number of people farming and gardening: 1 = exactly as set. `record(hour, total)`
   * is called with the running donation total after each hour.
   *
   * Seeds and sunflowers are averages, not whole-number dice rolls. Over an event
   * that luck is worth about 1%, tiny next to not knowing how many people turn up.
   */
  function playEvent(d, activityOn, record) {
    const firstHour = new Date(d.startMs).getUTCDay() * 24;  // position in WEEK_PROFILE
    let stock = d.seedStock;          // seeds waiting to be planted
    let donated = d.current;          // sunflowers handed in
    let found = 0;
    let planted = 0;

    for (let h = 0; h < d.hours; h++) {
      const busy = WEEK_PROFILE[(firstHour + h) % 168] / PROFILE_MEAN;   // 1 = average hour
      const activity = busy * activityOn(Math.floor(h / 24));

      // 1. Plant from the stock, as far as gardeners' plots allow.
      const gardening = Math.min(d.gardenersAtWork * activity, d.gardeners);
      const plantNow = Math.min(stock, gardening * d.seedsPerGardenerHour);

      // 2. Farm. Extra farmers beyond the number of good spots find nothing.
      const farming = Math.min(d.farmers * activity, d.farmSpots);
      const findNow = farming * d.seedRate * 60;

      // 3. Seeds found this hour are plantable from the next hour.
      stock += findNow - plantNow;

      // 4. Harvest and donate. (NaN comparisons are false, so no date = no season.)
      const now = d.startMs + h * HOUR_MS;
      const inSeason = now >= d.seasonStartMs && now < d.seasonStartMs + DAY_MS;
      donated += plantNow * (d.perSeed + (inSeason ? 1 : 0)) * d.donatedShare;

      found += findNow;
      planted += plantNow;
      if (record) record(h, donated);
    }
    return { donated, found, planted, stock };
  }

  /** Value below which a fraction q of a sorted array falls (linear interpolation). */
  function quantile(sorted, q) {
    const pos = (sorted.length - 1) * q;
    const i = Math.floor(pos);
    return i + 1 < sorted.length ? sorted[i] + (pos - i) * (sorted[i + 1] - sorted[i]) : sorted[i];
  }

  /*
   * Repeats the event RUNS times. Each run gets
   *   one turnout multiplier for the whole event  exp(turnoutSigma * z)
   *   one multiplier per day                      exp(dailySigma * z - dailySigma^2 / 2)
   *
   * Turnout has a MEDIAN of 1: half of runs are busier than set and half quieter.
   * The daily one has a MEAN of 1. Days add up over the event, and exp(s * z) alone
   * averages exp(s^2 / 2), so without the correction bigger swings would quietly
   * add extra sunflowers instead of only spreading the results out.
   */
  function simulate(d) {
    const points = d.hours + 1;                       // includes the starting total
    const totals = new Float64Array(RUNS * points);   // grouped by hour for fast sorting
    for (let r = 0; r < RUNS; r++) {
      totals[r] = d.current;
      const turnout = Math.exp(d.turnoutSigma * DRAWS.turnout[r]);
      const activityOn = (day) => turnout
        * Math.exp(d.dailySigma * DRAWS.daily[r * MAX_DAYS + day] - d.dailySigma ** 2 / 2);
      playEvent(d, activityOn, (h, total) => { totals[(h + 1) * RUNS + r] = total; });
    }

    const p10 = new Float64Array(points);
    const p50 = new Float64Array(points);
    const p90 = new Float64Array(points);
    let reached = 0;
    for (let i = 0; i < points; i++) {
      const column = totals.subarray(i * RUNS, (i + 1) * RUNS);
      if (i === points - 1) for (const total of column) if (total >= d.goal) reached++;
      column.sort();
      p10[i] = quantile(column, 0.1);
      p50[i] = quantile(column, 0.5);
      p90[i] = quantile(column, 0.9);
    }
    return { p10, p50, p90, chance: reached / RUNS };
  }

  // ---------------------------------------------------------------------------
  // Everything the page shows
  // ---------------------------------------------------------------------------

  function run(p) {
    const d = derive(p);
    const sim = simulate(d);
    const asSet = playEvent(d, () => 1, null);        // the settings exactly, no uncertainty

    const last = sim.p50.length - 1;
    const remaining = Math.max(d.goal - d.current, 0);
    const summary = {
      remaining,
      chance: sim.chance,
      final: { p10: sim.p10[last], p50: sim.p50[last], p90: sim.p90[last] },
      neededPerDay: d.days > 0 ? remaining / d.days : NaN,
      projectedPerDay: d.days > 0 ? (sim.p50[last] - d.current) / d.days : NaN,
      seedsFound: asSet.found,
      seedsPlanted: asSet.planted,
      seedsLeft: asSet.stock,
    };

    const crossing = sim.p50.findIndex((total) => total >= d.goal);
    summary.finishMs = crossing >= 0 ? d.startMs + crossing * HOUR_MS : null;

    // What holds the total back? More than 5% of seeds unplanted at the end means
    // gardeners could not keep up; otherwise seeds are the limit.
    const seedsAvailable = asSet.found + d.seedStock;
    summary.limit = seedsAvailable === 0 ? "none"
      : asSet.stock > 0.05 * seedsAvailable ? "growing" : "seeds";

    // Needed to reach the goal exactly, each worked out on its own.
    // Average yield includes any season day; falls back to the plain yield.
    const yieldPerSeed = asSet.planted > 0
      ? (asSet.donated - d.current) / asSet.planted
      : d.perSeed * d.donatedShare;
    const seedsNeeded = yieldPerSeed > 0 ? remaining / yieldPerSeed : Infinity;
    summary.seedsNeeded = seedsNeeded;
    // Work to do divided by what one person gets through. No work = nobody needed.
    const peopleFor = (seeds, seedsPerPerson) =>
      seeds <= 0 ? 0 : seedsPerPerson > 0 ? seeds / seedsPerPerson : Infinity;
    summary.farmersNeeded = peopleFor(seedsNeeded - d.seedStock, d.seedRate * 60 * d.hours);
    summary.gardenersNeeded = peopleFor(seedsNeeded, d.seedsPerGardenerHour * d.gardenHours * d.days);

    return { derived: d, sim, summary };
  }

  const api = {
    run, derive, simulate, playEvent, musicChance, harvestPerSeed, parseDate, quantile,
    WEEK_PROFILE, PROFILE_MEAN, RUNS, MAX_DAYS, HOUR_MS, DAY_MS,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SunflowerModel = api;
})(typeof window !== "undefined" ? window : globalThis);
