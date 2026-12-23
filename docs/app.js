/*
 * INTERFACE for the sunflower model: controls, live figures, chart, PNG export.
 * No event maths here. Everything calculated comes from model.js.
 */
(function () {
  "use strict";
  const M = window.SunflowerModel;
  const $ = (id) => document.getElementById(id);

  // ---------------------------------------------------------------------------
  // Number and date formatting
  // ---------------------------------------------------------------------------
  const whole = (v) => Number.isFinite(v) ? Math.round(v).toLocaleString("en-GB") : "–";
  const upTo = (v, places) => Number.isFinite(v)
    ? v.toLocaleString("en-GB", { maximumFractionDigits: places }) : "–";
  const pct = (v, places = 0) => `${upTo(v * 100, places)}%`;
  const dateText = (ms, options) => new Date(ms).toLocaleDateString("en-GB", { timeZone: "UTC", ...options });
  const shortDate = (ms) => dateText(ms, { day: "numeric", month: "short" });
  const longDate = (ms) => dateText(ms, { day: "numeric", month: "short", year: "numeric" });
  const plural = (n, word) => `${upTo(n, 1)} ${word}${n === 1 ? "" : "s"}`;
  const people = (v) => !Number.isFinite(v) ? "Not possible" : v < 10 ? upTo(v, 1) : whole(v);

  function chanceText(chance) {
    if (chance < 0.01) return "<1%";
    if (chance > 0.99) return ">99%";
    return pct(chance);
  }

  function todayText() {
    const t = new Date();
    const two = (n) => String(n).padStart(2, "0");
    return `${t.getFullYear()}-${two(t.getMonth() + 1)}-${two(t.getDate())}`;
  }

  // ---------------------------------------------------------------------------
  // Default settings (fractions are 0-1; see model.js for what each one does)
  // ---------------------------------------------------------------------------
  const DEFAULTS = {
    goal: 17500, current: 1370, readingDate: "2026-12-23", endDate: "2027-01-06",
    avgPlayers: 245, drevaShare: 0.6, participation: 0.1, hoursPerPlayer: 3,
    // Linked values are stored as a fraction of participants, so they scale with them:
    // 1.5 farmers out of 14.7 online, and 1.5% of all players out of the 6% taking part.
    farmersLinked: true, farmerFraction: 1.5 / (245 * 0.6 * 0.1), farmersFixed: 1.5,
    seedRate: 0.3, farmSpots: 12, seedStock: 0,
    gardenersLinked: true, gardenerFraction: 0.015 / (0.6 * 0.1), gardenerShareFixed: 0.015,
    gardenerOverride: null, gardenHours: 1, potionShare: 1, gapSeconds: 45, plots: 3,
    displayChance: 0.25, musicians: 1.5, musicStrength: 1, stacking: "add",
    seasonDate: "", donatedShare: 1,
    turnoutSigma: 0.4, dailySigma: 0.15,
  };
  const STORE = "sunflower-dashboard-v1";
  // Identifies the count published in DEFAULTS. It is saved with a visitor's settings, so
  // load() can tell when a newer count has been published since their last visit.
  const PUBLISHED_COUNT = `${DEFAULTS.current} on ${DEFAULTS.readingDate}`;

  let settings = load();
  let result = M.run(settings);

  function load() {
    try {
      const { publishedCount, ...saved } = JSON.parse(localStorage.getItem(STORE) || "{}");
      // New count published: use it and its date, and keep the visitor's other settings.
      if (publishedCount !== PUBLISHED_COUNT) {
        delete saved.current;
        delete saved.readingDate;
      }
      return { ...DEFAULTS, ...saved };
    } catch {
      return { ...DEFAULTS };
    }
  }
  function save() {
    try { localStorage.setItem(STORE, JSON.stringify({ ...settings, publishedCount: PUBLISHED_COUNT })); } catch { /* private window: settings just won't persist */ }
  }

  // ---------------------------------------------------------------------------
  // Controls
  //
  // `scale` converts a stored value to the displayed one (100 for percentages).
  // `read` / `write` are only needed where a control isn't a plain setting.
  // `hint(d, s)` returns text, or { warn: text } for a problem worth flagging.
  // ---------------------------------------------------------------------------
  const GROUPS = [
    {
      title: "Event", controls: [
        { key: "goal", type: "number", label: "Sunflower goal", min: 1, max: 1e6, step: 1 },
        { key: "current", type: "number", label: "Sunflowers submitted so far", min: 0, max: 1e6, step: 1 },
        {
          key: "readingDate", type: "date", label: "Date of that count",
          hint: () => {
            const today = todayText();
            return settings.readingDate < today && today <= settings.endDate
              ? { warn: `Today is ${shortDate(M.parseDate(today))}. Update the count and this date together.` } : "";
          },
        },
        {
          key: "endDate", type: "date", label: "Event ends",
          hint: (d) => !d.datesValid ? { warn: "Enter both dates." }
            : d.days === 0 ? { warn: "The event ends on or before the date of the count." }
            : d.daysCapped ? { warn: `Only the first ${M.MAX_DAYS} days are modelled.` }
            : `${plural(d.days, "day")} remaining`,
        },
      ],
    },
    {
      title: "Players", controls: [
        {
          key: "avgPlayers", type: "slider", label: "Average players online, both servers", min: 20, max: 600, typeMax: 10000, step: 1,
          hint: () => "SteamDB average for 16–22 December: 245",
        },
        {
          key: "drevaShare", type: "slider", label: "Players on Dreva", min: 0, max: 100, step: 1, scale: 100, unit: "%",
          ends: () => [`Arisetsu ${pct(1 - settings.drevaShare)}`, `Dreva ${pct(settings.drevaShare)}`],
        },
        {
          key: "participation", type: "slider", label: "Players taking part in the event", min: 0, max: 100, step: 0.5, scale: 100, unit: "%",
          hint: (d) => `On average ${upTo(d.drevaOnline, 0)} players are online on Dreva, and ${upTo(d.participantsOnline, 1)} of them are taking part`,
        },
        {
          key: "hoursPerPlayer", type: "slider", label: "Time online per player per day", min: 0.5, max: 12, step: 0.25, unit: "hours",
          hint: (d) => `Assumed. Gives ${whole(d.uniquePlayers)} different players a day, ${whole(d.participantsUnique)} of them taking part on Dreva`,
        },
      ],
    },
    {
      title: "Farming seeds", controls: [
        {
          key: "farmers", type: "slider", label: "Average players farming seeds until the event ends", min: 0, max: 30, typeMax: 1000, step: 0.1,
          read: (d) => d.farmers,
          write: (v, d) => {
            if (!settings.farmersLinked) settings.farmersFixed = v;
            else if (d.participantsOnline > 0) settings.farmerFraction = Math.min(v / d.participantsOnline, 1);
          },
          hint: (d) => d.farmersCapped || (d.farmers > 0 && d.farmers >= d.participantsOnline - 1e-9)
            ? { warn: `Capped at the ${upTo(d.participantsOnline, 1)} participants online. Raise participation to go higher.` }
            : `At any one moment. ${pct(d.participantsOnline ? d.farmers / d.participantsOnline : 0)} of the participants online`,
        },
        {
          key: "farmersLinked", type: "check", label: "Scale with participation",
          write: (on, d) => { settings.farmersFixed = d.farmers; relinkFarmers(d); settings.farmersLinked = on; },
        },
        {
          key: "seedRate", type: "slider", label: "Average seeds per player per minute", min: 0, max: 0.6, step: 0.01,
          ticks: [[0.15, "1.5 per 10 min"], [0.3, "3"], [0.6, "6"]],
        },
        {
          type: "total", label: "Total seeds farmed by all players",
          text: (d) => [`${upTo(d.seedsPerMinute, 2)} seeds per minute`,
            `${whole(d.seedsPerMinute * 60)} an hour, ${whole(d.seedsPerMinute * 1440)} a day`],
        },
        {
          key: "farmSpots", type: "slider", label: "Farming spots", min: 1, max: 60, step: 1,
          hint: () => "Farmers beyond this number find nothing. Default is one per known location",
        },
        { key: "seedStock", type: "number", label: "Seeds already collected", min: 0, max: 1e6, step: 1 },
      ],
    },
    {
      title: "Growing", controls: [
        {
          key: "gardeners", type: "slider", label: "Players on Dreva, taking part, with Gardening 95", min: 0, max: 20, step: 0.1, scale: 100, unit: "%",
          inactive: (d) => d.gardenerOverride,
          read: (d) => d.gardenerShare,
          write: (v, d) => {
            if (!settings.gardenersLinked) settings.gardenerShareFixed = v;
            else if (d.participantShare > 0) settings.gardenerFraction = Math.min(v / d.participantShare, 1);
          },
          hint: (d) => {
            if (d.gardenerOverride) return "Not used while an exact number is entered below";
            if (d.gardenersCapped || (d.gardenerShare > 0 && d.gardenerShare >= d.participantShare - 1e-9)) {
              return { warn: `Capped at ${pct(d.participantShare, 1)}, the share of all players taking part on Dreva.` };
            }
            return `Share of all Project Gorgon players. Equals ${upTo(d.gardeners, 0)} gardeners`;
          },
        },
        {
          key: "gardenersLinked", type: "check", label: "Scale with participation",
          inactive: (d) => d.gardenerOverride,
          write: (on, d) => { settings.gardenerShareFixed = d.gardenerShare; relinkGardeners(d); settings.gardenersLinked = on; },
        },
        {
          key: "gardenerOverride", type: "number", label: "Exact number of gardeners (overrides the slider)", min: 0, max: 1e5, step: 1, optional: true,
          hint: (d) => d.gardenerOverride && d.gardeners > d.participantsUnique
            ? { warn: `More than the ${whole(d.participantsUnique)} players taking part on Dreva at these settings.` }
            : d.gardenerOverride ? "In use. Clear it to go back to the slider" : "",
        },
        { key: "gardenHours", type: "slider", label: "Gardening time per gardener per day", min: 0, max: 12, step: 0.25, unit: "hours" },
        {
          key: "potionShare", type: "slider", label: "Gardening done with the Gardenmaster buff", min: 0, max: 100, step: 1, scale: 100, unit: "%",
          hint: (d) => `Average growth time ${Math.floor(d.growSeconds / 60)} min ${upTo(d.growSeconds % 60, 1)} s`,
        },
        {
          key: "gapSeconds", type: "slider", label: "Extra time per planting", min: 0, max: 180, step: 5, unit: "seconds",
          hint: () => "Watering delays, harvesting and replanting",
        },
        {
          key: "plots", type: "slider", label: "Flowers growing at once per gardener", min: 1, max: 6, step: 1,
          hint: () => "The wiki gives a limit of 3",
        },
        {
          type: "total", label: "Most seeds gardeners can plant",
          text: (d) => [`${whole(d.gardenersAtWork * d.seedsPerGardenerHour * 24)} seeds a day`,
            `${upTo(d.seedsPerGardenerHour, 1)} an hour for each gardener`],
        },
      ],
    },
    {
      title: "Harvest bonuses", controls: [
        {
          key: "displayChance", type: "slider", label: "Gardening Display double harvest chance", min: 0, max: 40, step: 1, scale: 100, unit: "%",
          ticks: [[0.1, "A 10%"], [0.17, "B 17%"], [0.25, "C 25%"], [0.32, "D 32%"], [0.4, "E 40%"]],
        },
        {
          key: "musicians", type: "slider", label: "Average musicians while gardening", min: 0, max: 12, step: 0.1,
          hint: (d) => `Music bonus chance: ${pct(d.musicChance)} per plant`,
        },
        {
          key: "musicStrength", type: "slider", label: "Music strength against the 2015 figures", min: 0, max: 400, step: 5, scale: 100, unit: "%",
          hint: () => "The published odds are for level 10 skills. The effect of higher levels is unknown",
        },
        {
          key: "stacking", type: "select", label: "If both bonuses succeed",
          options: [["add", "+1 each, 3 in total"], ["multiply", "Doubled twice, 4 in total"], ["single", "Only one counts, 2 in total"]],
          hint: () => "Not confirmed in game",
        },
        {
          key: "seasonDate", type: "date", label: "Sunflower season day (optional)", optional: true,
          hint: (d) => {
            if (!Number.isFinite(d.seasonStartMs)) return "Leave blank for none. Adds a guaranteed +1 to each harvest that day";
            return d.seasonStartMs < d.startMs || d.seasonStartMs >= d.startMs + d.hours * M.HOUR_MS
              ? { warn: "This day is outside the event." } : "Runs from 05:00 UTC (midnight EST) for 24 hours";
          },
        },
        {
          key: "donatedShare", type: "slider", label: "Sunflowers donated, not kept or lost", min: 0, max: 100, step: 1, scale: 100, unit: "%",
        },
        {
          type: "total", label: "Average harvest from one seed",
          text: (d) => [`${upTo(d.perSeed, 2)} sunflowers`, `1 plus display ${pct(d.displayChance)} and music ${pct(d.musicChance)}`],
        },
      ],
    },
    {
      title: "Uncertainty", controls: [
        {
          key: "turnoutSigma", type: "slider", label: "Uncertainty in overall turnout", min: 0, max: 100, step: 5, scale: 100, unit: "%",
          hint: () => `About two thirds of runs have ${upTo(Math.exp(-settings.turnoutSigma), 2)} to ${upTo(Math.exp(settings.turnoutSigma), 2)} times the farmers and gardeners set here`,
        },
        { key: "dailySigma", type: "slider", label: "Swings from one day to the next", min: 0, max: 50, step: 5, scale: 100, unit: "%" },
      ],
    },
  ];
  const ALL_CONTROLS = GROUPS.flatMap((g) => g.controls);

  // When a link is switched, keep the number on screen and store its new fraction.
  function relinkFarmers(d) {
    if (d.participantsOnline > 0) settings.farmerFraction = d.farmers / d.participantsOnline;
  }
  function relinkGardeners(d) {
    if (d.participantShare > 0) settings.gardenerFraction = d.gardenerShare / d.participantShare;
  }

  const stored = (c) => c.read ? c.read(result.derived) : settings[c.key];
  const decimals = (step) => (String(step).split(".")[1] || "").length;

  function commit(c, value) {
    if (c.write) c.write(value, result.derived);
    else settings[c.key] = value;
    save();
    schedule();
  }

  function element(tag, props, ...children) {
    const el = Object.assign(document.createElement(tag), props);
    el.append(...children);
    return el;
  }

  /** Builds one control and gives it an `update(d)` that refreshes it from the model. */
  function build(c) {
    const box = element("div", { className: "control" });
    const id = `c-${c.key}`;
    const scale = c.scale || 1;
    const updates = [];

    if (c.type === "total") {
      box.classList.add("total");
      const value = element("strong", {});
      const note = element("span", { className: "hint" });
      box.append(element("span", { textContent: c.label }), value, note);
      c.update = (d) => { [value.textContent, note.textContent] = c.text(d); };
      return box;
    }

    if (c.type === "check") {
      const input = element("input", { type: "checkbox", id });
      input.addEventListener("change", () => commit(c, input.checked));
      const label = element("label", { className: "check" }, input, c.label);
      box.append(label);
      c.update = (d) => { input.checked = settings[c.key]; input.disabled = !!(c.inactive && c.inactive(d)); };
      return box;
    }

    // Main input: the box to type in (or the date picker or list).
    let input;
    if (c.type === "select") {
      input = element("select", { id });
      for (const [value, text] of c.options) input.append(element("option", { value, textContent: text }));
      input.addEventListener("change", () => commit(c, input.value));
      updates.push(() => { input.value = settings[c.key]; });
    } else if (c.type === "date") {
      input = element("input", { type: "date", id });
      input.addEventListener("change", () => {
        if (input.value || c.optional) commit(c, input.value);
        else input.value = settings[c.key];
      });
      updates.push(() => { if (document.activeElement !== input) input.value = settings[c.key]; });
    } else {
      input = element("input", { type: "number", id, min: c.min, step: c.step });
      if (c.optional) input.placeholder = "none";
      const show = () => {
        const v = stored(c);
        input.value = v === null ? "" : +(v * scale).toFixed(decimals(c.step));
      };
      input.addEventListener("input", () => {
        if (input.value === "") { if (c.optional) commit(c, null); return; }
        const v = Number(input.value);
        // `typeMax` lets a typed number go past the end of the slider where that makes sense.
        if (Number.isFinite(v)) commit(c, Math.min(Math.max(v, c.min), c.typeMax || c.max) / scale);
      });
      input.addEventListener("blur", show);
      updates.push(() => { if (document.activeElement !== input) show(); });
    }

    const field = element("span", { className: "field" }, input);
    if (c.unit) field.append(c.unit);
    box.append(element("div", { className: "row" }, element("label", { htmlFor: id, textContent: c.label }), field));

    if (c.type === "slider") {
      if (c.ends) {
        const left = element("span", {}), right = element("span", {});
        box.append(element("div", { className: "ends" }, left, right));
        updates.push(() => { [left.textContent, right.textContent] = c.ends(); });
      }
      if (c.ticks) {
        const ticks = element("div", { className: "ticks" });
        for (const [value, text] of c.ticks) {
          const tick = element("button", { type: "button", textContent: text, title: `Set to ${upTo(value * scale, 2)}${c.unit || ""}` });
          tick.style.setProperty("--at", (value * scale - c.min) / (c.max - c.min));
          tick.addEventListener("click", () => commit(c, value));
          ticks.append(tick);
        }
        box.append(ticks);
      }
      const range = element("input", { type: "range", min: c.min, max: c.max, step: c.step, ariaLabel: c.label });
      range.addEventListener("input", () => commit(c, Number(range.value) / scale));
      box.append(range);
      updates.push((d) => {
        const v = stored(c) * scale;
        range.value = v;
        // The coloured part of the track must end under the thumb's centre.
        const at = Math.min(Math.max((v - c.min) / (c.max - c.min), 0), 1);
        range.style.setProperty("--fill", `calc(8px + (100% - 16px) * ${at})`);
        box.classList.toggle("inactive", !!(c.inactive && c.inactive(d)));
      });
    }

    if (c.hint) {
      const hint = element("div", { className: "hint", id: `${id}-hint` });
      input.setAttribute("aria-describedby", hint.id);
      box.append(hint);
      updates.push((d) => {
        const h = c.hint(d);
        hint.textContent = h.warn || h;
        hint.hidden = !(h.warn || h);
        hint.classList.toggle("warn", !!h.warn);
      });
    }
    c.update = (d) => updates.forEach((u) => u(d));
    return box;
  }

  for (const g of GROUPS) {
    const group = element("div", { className: "group" }, ...g.controls.map(build));
    $("controls").append(element("details", { className: "panel", open: true }, element("summary", { textContent: g.title }), group));
  }
  $("controls").addEventListener("submit", (e) => e.preventDefault());

  // ---------------------------------------------------------------------------
  // Text results (also reused by the PNG export)
  // ---------------------------------------------------------------------------
  function headline() {
    const { derived: d, summary: s } = result;
    const finish = d.current >= d.goal ? "Already reached"
      : s.finishMs !== null ? shortDate(s.finishMs) : "Not before the end";
    return [
      { cls: "chance", label: `Chance of reaching ${whole(d.goal)}`, value: chanceText(s.chance) },
      { label: "Typical final total", value: whole(s.final.p50), note: `80% of runs: ${whole(s.final.p10)} to ${whole(s.final.p90)}` },
      { label: "Sunflowers per day", value: whole(s.projectedPerDay), note: `${whole(s.neededPerDay)} needed` },
      { cls: "finish", label: "Goal typically reached", value: finish, note: `${plural(d.days, "day")} remaining` },
    ];
  }

  function verdict() {
    const { derived: d, summary: s } = result;
    if (d.hours === 0) return "Set an end date after the date of the count to see a projection.";
    if (s.limit === "none") return "No seeds are being farmed, so nothing can be grown.";
    if (s.limit === "growing") return `Growing is the limit: ${whole(s.seedsLeft)} seeds would be left unplanted. More gardeners or gardening time would help most.`;
    return "Seeds are the limit: gardeners can plant nearly everything that is found. More farming would help most.";
  }

  function warnings() {
    const { derived: d } = result;
    const busy = d.farmers + d.gardenersAtWork;
    return busy > d.participantsOnline + 1e-9
      ? ` Farming and gardening together use ${upTo(busy, 1)} people at a time, but only ${upTo(d.participantsOnline, 1)} participants are online.` : "";
  }

  function needs() {
    const { derived: d, summary: s } = result;
    return [
      ["Players farming at any moment", people(d.farmers), people(s.farmersNeeded)],
      ["Level 95 gardeners taking part", people(d.gardeners), people(s.gardenersNeeded)],
      ["Seeds by the end", whole(s.seedsFound + d.seedStock), whole(s.seedsNeeded)],
    ];
  }

  /** The straight line from today's count to the goal on the last day. */
  const onPace = (hour) => {
    const d = result.derived;
    return d.current + Math.max(d.goal - d.current, 0) * hour / d.hours;
  };

  function renderText() {
    const { derived: d, sim } = result;
    $("stats").replaceChildren(...headline().map((s) => element("div", { className: `stat ${s.cls || ""}` },
      element("div", { className: "label", textContent: s.label }),
      element("div", { className: "value", textContent: s.value }),
      element("div", { className: "note", textContent: s.note || "" }))));
    $("verdict").textContent = verdict() + warnings();
    const rows = (list) => list.map((cells) => element("tr", {}, ...cells.map((t) => element("td", { textContent: t }))));
    $("needs").replaceChildren(...rows(needs()));
    const days = [];
    for (let day = 1; day <= d.days; day++) {
      const h = day * 24;
      days.push([shortDate(d.startMs + (day - 1) * M.DAY_MS), whole(sim.p50[h]), whole(sim.p10[h]), whole(sim.p90[h]), whole(onPace(h))]);
    }
    $("daily").replaceChildren(...rows(days));
  }

  // ---------------------------------------------------------------------------
  // Chart. One function draws both the live chart and the exported one.
  // ---------------------------------------------------------------------------
  const FONT = '"Segoe UI", system-ui, sans-serif';
  const LIGHT = { panel: "#ffffff", ink: "#1a201b", muted: "#586159", line: "#dde2dc", series: "#b87100" };

  function pageTheme() {
    const css = getComputedStyle(document.documentElement);
    return Object.fromEntries(Object.keys(LIGHT).map((k) => [k, css.getPropertyValue(`--${k}`).trim()]));
  }

  /** A round step that splits `range` into at most `count` parts. */
  function niceStep(range, count) {
    const rough = range / count;
    const power = 10 ** Math.floor(Math.log10(rough));
    return [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= rough);
  }

  const compact = (v) => v >= 1000 ? `${upTo(v / 1000, 1)}K` : whole(v);

  function drawChart(ctx, area, theme, hoverHour) {
    const { derived: d, sim, summary: s } = result;
    ctx.save();
    ctx.translate(area.x, area.y);
    ctx.font = `13px ${FONT}`;
    ctx.textBaseline = "middle";

    const left = 40, right = 58, top = 30, bottom = 26;
    const w = area.w - left - right, h = area.h - top - bottom;

    if (d.hours === 0) {
      ctx.fillStyle = theme.muted;
      ctx.fillText("No days left to project.", left, top + h / 2);
      ctx.restore();
      return null;
    }

    // Vertical scale: always shows the goal and the typical run. A very wide band
    // may run off the top, so it can't squash everything else flat.
    const highest = Math.max(d.goal * 1.2, Math.min(s.final.p90 * 1.04, s.final.p50 * 1.6));
    const step = niceStep(highest, Math.max(3, Math.floor(h / 55)));
    const yMax = Math.ceil(highest / step) * step;
    const X = (hour) => left + hour / d.hours * w;
    const Y = (v) => top + h - Math.min(v, yMax * 2) / yMax * h;

    // Grid and vertical axis
    ctx.lineWidth = 1;
    for (let v = 0; v <= yMax + 1e-6; v += step) {
      const y = Math.round(Y(v)) + 0.5;
      ctx.strokeStyle = theme.line;
      ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(left + w, y); ctx.stroke();
      ctx.fillStyle = theme.muted; ctx.textAlign = "right";
      ctx.fillText(compact(v), left - 8, y);
    }

    // Date axis: a label every 1, 2, 3, 7 or 14 days, whichever fits
    const fits = Math.max(1, Math.floor(w / 62));
    const every = [1, 2, 3, 7, 14, 28].find((n) => d.days / n <= fits) || 28;
    ctx.textAlign = "center";
    for (let day = 0; day <= d.days; day += every) {
      ctx.fillText(shortDate(d.startMs + day * M.DAY_MS), X(day * 24), top + h + 15);
    }

    ctx.save();
    ctx.beginPath(); ctx.rect(left, top - 2, w + right, h + 3); ctx.clip();

    // Season day
    const seasonFrom = (d.seasonStartMs - d.startMs) / M.HOUR_MS;
    if (seasonFrom >= 0 && seasonFrom < d.hours) {
      const to = Math.min(seasonFrom + 24, d.hours);
      ctx.globalAlpha = 0.6; ctx.fillStyle = theme.line;
      ctx.fillRect(X(seasonFrom), top, X(to) - X(seasonFrom), h);
      ctx.globalAlpha = 1; ctx.fillStyle = theme.muted;
      ctx.fillText("Season", X((seasonFrom + to) / 2), top + h - 10);
    }

    const trace = (values, from, to, dir) => {
      for (let i = from; i !== to + dir; i += dir) ctx.lineTo(X(i), Y(values[i]));
    };

    // Band holding the middle 80% of runs
    ctx.beginPath();
    trace(sim.p90, 0, d.hours, 1);
    trace(sim.p10, d.hours, 0, -1);
    ctx.closePath();
    ctx.globalAlpha = 0.16; ctx.fillStyle = theme.series; ctx.fill(); ctx.globalAlpha = 1;

    // Pace needed, then the goal
    ctx.strokeStyle = theme.muted; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(X(0), Y(d.current)); ctx.lineTo(X(d.hours), Y(Math.max(d.goal, d.current))); ctx.stroke();
    ctx.lineWidth = 1.5; ctx.setLineDash([6, 4]);
    ctx.beginPath(); ctx.moveTo(left, Y(d.goal)); ctx.lineTo(left + w, Y(d.goal)); ctx.stroke();
    ctx.setLineDash([]);

    // Typical run
    ctx.strokeStyle = theme.series; ctx.lineWidth = 2; ctx.lineJoin = "round";
    ctx.beginPath(); trace(sim.p50, 0, d.hours, 1); ctx.stroke();

    const dot = (hour, v) => {
      ctx.beginPath(); ctx.arc(X(hour), Y(v), 5, 0, 2 * Math.PI);
      ctx.fillStyle = theme.series; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = theme.panel; ctx.stroke();
    };
    dot(d.hours, s.final.p50);
    if (hoverHour !== null) {
      ctx.strokeStyle = theme.muted; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(X(hoverHour), top); ctx.lineTo(X(hoverHour), top + h); ctx.stroke();
      dot(hoverHour, sim.p50[hoverHour]);
    }
    ctx.restore();

    // Direct labels
    ctx.fillStyle = theme.ink; ctx.textAlign = "left";
    ctx.fillText(`Goal ${whole(d.goal)}`, left + 6, Y(d.goal) - 10);
    ctx.font = `600 13px ${FONT}`;
    ctx.fillText(whole(s.final.p50), left + w + 10, Y(s.final.p50));
    ctx.font = `13px ${FONT}`;

    // Legend, packed closer together on narrow screens
    const narrow = w < 330;
    let x = narrow ? 0 : left;
    const key = (text, swatch) => {
      swatch(x);
      ctx.fillStyle = theme.muted;
      ctx.fillText(text, x + 26, 9);
      x += 26 + ctx.measureText(text).width + (narrow ? 8 : 20);
    };
    const lineKey = (colour, width) => (at) => {
      ctx.strokeStyle = colour; ctx.lineWidth = width;
      ctx.beginPath(); ctx.moveTo(at, 9); ctx.lineTo(at + 20, 9); ctx.stroke();
    };
    key("Typical run", lineKey(theme.series, 2));
    key("80% of runs", (at) => {
      ctx.globalAlpha = 0.25; ctx.fillStyle = theme.series; ctx.fillRect(at, 4, 20, 10); ctx.globalAlpha = 1;
    });
    key("Pace needed", lineKey(theme.muted, 1));

    ctx.restore();
    return { left: area.x + left, width: w };
  }

  const canvas = $("canvas");
  let plot = null;
  let hover = null;

  function renderChart() {
    const { clientWidth: w, clientHeight: h } = canvas;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    const ctx = canvas.getContext("2d");
    ctx.scale(ratio, ratio);
    if (hover !== null) hover = Math.min(hover, result.derived.hours);
    plot = drawChart(ctx, { x: 0, y: 0, w, h }, pageTheme(), hover);
    renderTip();
  }

  function renderTip() {
    const tip = $("tip");
    tip.style.visibility = plot && hover !== null ? "visible" : "hidden";
    if (!plot || hover === null) return;
    const { derived: d, sim } = result;
    const time = new Date(d.startMs + hover * M.HOUR_MS).toLocaleString("en-GB",
      { timeZone: "UTC", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    tip.replaceChildren(element("strong", { textContent: `${whole(sim.p50[hover])} typical` }),
      `80% of runs: ${whole(sim.p10[hover])} to ${whole(sim.p90[hover])}`, element("br", {}),
      `Pace needed: ${whole(onPace(hover))}`, element("br", {}), `${time} UTC`);
    const x = plot.left + hover / d.hours * plot.width;
    const flip = x + tip.offsetWidth + 14 > canvas.clientWidth;
    tip.style.transform = `translate(${Math.max(0, flip ? x - tip.offsetWidth - 12 : x + 12)}px, 34px)`;
  }

  canvas.addEventListener("pointermove", (e) => {
    if (!plot) return;
    const at = (e.clientX - canvas.getBoundingClientRect().left - plot.left) / plot.width;
    hover = Math.round(Math.min(Math.max(at, 0), 1) * result.derived.hours);
    renderChart();
  });
  canvas.addEventListener("pointerleave", () => { hover = null; renderChart(); });

  // ---------------------------------------------------------------------------
  // PNG export: headline, chart, then every setting and calculated value
  // ---------------------------------------------------------------------------

  /** [title, [[label, value], ...]] for each group, in the order shown on the page. */
  function reportGroups() {
    const d = result.derived;
    const valueText = (c) => {
      if (c.type === "total") return c.text(d)[0];
      if (c.type === "check") return settings[c.key] ? "Yes" : "No";
      if (c.type === "select") return c.options.find(([v]) => v === settings[c.key])[1];
      if (c.type === "date") return settings[c.key] ? longDate(M.parseDate(settings[c.key])) : "None";
      const v = stored(c);
      if (v === null) return "None";
      const number = upTo(v * (c.scale || 1), 2);
      const unit = c.unit === "%" ? "%" : c.unit ? ` ${number === "1" ? c.unit.replace(/s$/, "") : c.unit}` : "";
      return number + unit;
    };
    const extra = {
      "Event": [["Days remaining", upTo(d.days, 0)]],
      "Players": [
        ["Players on Arisetsu", pct(1 - settings.drevaShare)],
        ["Average online on Dreva", upTo(d.drevaOnline, 1)],
        ["Average participants online on Dreva", upTo(d.participantsOnline, 1)],
        ["Different players per day, both servers", whole(d.uniquePlayers)],
      ],
      "Growing": [
        ["Gardeners used in the calculation", upTo(d.gardeners, 1)],
        ["Average growth time", `${upTo(d.growSeconds, 1)} seconds`],
      ],
      "Harvest bonuses": [["Music bonus chance per plant", pct(d.musicChance, 1)]],
      "Uncertainty": [["Simulated runs", whole(M.RUNS)]],
    };
    return GROUPS.map((g) => [g.title, [
      ...g.controls.map((c) => [
        c.key === "gardeners" && d.gardenerOverride ? `${c.label} (not used)` : c.label, valueText(c)]),
      ...(extra[g.title] || []),
    ]]);
  }

  function reportCanvas() {
    const theme = LIGHT;
    const W = 1500, pad = 44, gutter = 44, rowHeight = 23;
    const columnWidth = (W - 2 * pad - 2 * gutter) / 3;

    // Share the groups between three columns, each new group going to the shortest.
    const columns = [[], [], []];
    const heights = [0, 0, 0];
    for (const group of reportGroups()) {
      const i = heights.indexOf(Math.min(...heights));
      columns[i].push(group);
      heights[i] += 34 + group[1].length * rowHeight + 18;
    }
    const chartTop = 218, chartHeight = 560;
    const settingsTop = chartTop + chartHeight + 44;
    const H = settingsTop + 30 + Math.max(...heights) + 34;

    const out = document.createElement("canvas");
    const ratio = 2;
    out.width = W * ratio; out.height = H * ratio;
    const ctx = out.getContext("2d");
    ctx.scale(ratio, ratio);
    ctx.fillStyle = theme.panel; ctx.fillRect(0, 0, W, H);

    const text = (t, x, y, { size = 14, weight = 400, colour = theme.ink, align = "left", max } = {}) => {
      ctx.font = `${weight} ${size}px ${FONT}`;
      ctx.fillStyle = colour; ctx.textAlign = align; ctx.textBaseline = "alphabetic";
      ctx.fillText(t, x, y, max);
      return ctx.measureText(t).width;
    };
    const rule = (x, y, width) => { ctx.fillStyle = theme.line; ctx.fillRect(x, y, width, 1); };

    text("Dreva sunflower event projection", pad, 56, { size: 26, weight: 600 });
    text(`Made ${longDate(Date.parse(todayText()))}`, W - pad, 56, { colour: theme.muted, align: "right" });

    headline().forEach((s, i) => {
      const x = pad + i * (W - 2 * pad) / 4;
      text(s.label, x, 98, { colour: theme.muted });
      text(s.value, x, 134, { size: 30, weight: 600 });
      if (s.note) text(s.note, x, 158, { colour: theme.muted });
    });
    text(verdict() + warnings(), pad, 194, { max: W - 2 * pad });

    drawChart(ctx, { x: pad - 6, y: chartTop, w: W - 2 * pad + 6, h: chartHeight }, theme, null);

    text("Settings used", pad, settingsTop, { size: 18, weight: 600 });
    columns.forEach((groups, i) => {
      const x = pad + i * (columnWidth + gutter);
      let y = settingsTop + 34;
      for (const [title, rows] of groups) {
        text(title, x, y, { size: 15, weight: 600 });
        y += 10;
        for (const [label, value] of rows) {
          rule(x, y, columnWidth);
          const valueWidth = text(value, x + columnWidth, y + 16, { align: "right", weight: 600 });
          text(label, x, y + 16, { colour: theme.muted, max: columnWidth - valueWidth - 12 });
          y += rowHeight;
        }
        y += 42;
      }
    });
    return out;
  }

  $("export").addEventListener("click", () => {
    reportCanvas().toBlob((blob) => {
      const url = URL.createObjectURL(blob);
      const link = element("a", { href: url, download: `dreva-sunflower-projection-${todayText()}.png` });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }, "image/png");
  });

  // ---------------------------------------------------------------------------
  // Update loop: at most one recalculation per screen refresh
  // ---------------------------------------------------------------------------
  let queued = false;
  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; render(); });
  }
  function render() {
    result = M.run(settings);
    for (const c of ALL_CONTROLS) c.update(result.derived);
    renderText();
    renderChart();
  }

  $("reset").addEventListener("click", () => {
    settings = { ...DEFAULTS };
    save();
    render();
  });
  new ResizeObserver(renderChart).observe(canvas);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", renderChart);

  // For testing from the browser console.
  window.sunflowerApp = { reportCanvas, get settings() { return settings; }, get result() { return result; } };
  render();
})();
