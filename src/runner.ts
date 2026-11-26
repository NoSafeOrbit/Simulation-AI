import { createBot, listBotsSummary } from "./bots/index.ts";
import { FLEET_PRESETS, listShipTemplatesSummary } from "./catalog.ts";
import { GameEngine } from "./engine.ts";
import { RULE_PROVENANCE_CATALOG, RulesConfig } from "./rules_config.ts";

export function getCatalogPayload(): Record<string, unknown> {
  return {
    bots: listBotsSummary(),
    ships: listShipTemplatesSummary(),
    fleet_presets: Object.values(FLEET_PRESETS),
    rule_provenance: RULE_PROVENANCE_CATALOG,
    default_rules: new RulesConfig().toDict(),
  };
}

export function runMatch(params: {
  p1_bot_id: string;
  p2_bot_id: string;
  p1_fleet_ids?: string[] | null;
  p2_fleet_ids?: string[] | null;
  rules?: RulesConfig | null;
  seed?: number;
  record_events?: boolean;
}): Record<string, unknown> {
  const cfg = params.rules ?? new RulesConfig();
  const seed = params.seed ?? 42;
  const recordEvents = params.record_events ?? true;

  const engine = new GameEngine({
    rules: cfg,
    seed,
    recordEvents,
  });
  const bot0 = createBot(params.p1_bot_id, seed + 1);
  const bot1 = createBot(params.p2_bot_id, seed + 2);
  const state = engine.playMatch(
    bot0,
    bot1,
    params.p1_fleet_ids,
    params.p2_fleet_ids,
  );

  return {
    seed,
    rounds: state.round_num,
    winner: state.winner,
    finish_reason: state.finish_reason,
    map_radius: cfg.map_radius,
    capture_scores: [...state.capture_scores],
    capture_zones: state.capture_zones.map((z) => [...z]),
    p1_bot: params.p1_bot_id,
    p2_bot: params.p2_bot_id,
    ships: state.ships.map((s) => ({
      id: s.id,
      name: s.name,
      ship_class: s.template.ship_class,
      owner_id: s.owner_id,
      destroyed: s.destroyed,
      disabled: s.disabled,
      hull: s.hull,
      max_hull: s.template.max_hull,
      stats: { ...s.stats },
    })),
    events: state.events,
  };
}

function roundTo(val: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(val * factor) / factor;
}

export function runTournament(params: {
  p1_bot_id: string;
  p2_bot_id: string;
  p1_fleet_ids?: string[] | null;
  p2_fleet_ids?: string[] | null;
  rules?: RulesConfig | null;
  num_games?: number;
  base_seed?: number;
  mirror_sides?: boolean;
}): Record<string, unknown> {
  const cfg = params.rules ?? new RulesConfig();
  const f1 =
    params.p1_fleet_ids && params.p1_fleet_ids.length > 0
      ? params.p1_fleet_ids
      : [...FLEET_PRESETS.sniper_fleet_a.ships];
  const f2 =
    params.p2_fleet_ids && params.p2_fleet_ids.length > 0
      ? params.p2_fleet_ids
      : [...FLEET_PRESETS.sniper_fleet_a.ships];
  const numGames = params.num_games ?? 100;
  const baseSeed = params.base_seed ?? 1000;
  const mirrorSides = params.mirror_sides ?? true;

  let p1Wins = 0;
  let p2Wins = 0;
  let draws = 0;
  let totalRounds = 0;

  let side0Wins = 0;
  let side1Wins = 0;

  const botTotals = [
    {
      shots: 0,
      hits: 0,
      glancing: 0,
      misses: 0,
      normal_dmg: 0,
      ion_dmg: 0,
      ships_lost: 0,
      ships_disabled: 0,
    },
    {
      shots: 0,
      hits: 0,
      glancing: 0,
      misses: 0,
      normal_dmg: 0,
      ion_dmg: 0,
      ships_lost: 0,
      ships_disabled: 0,
    },
  ];

  const classStatsMap = new Map<
    string,
    {
      deployed: number;
      survived: number;
      disabled: number;
      normal_dmg: number;
      ion_dmg: number;
      shots: number;
      hits: number;
    }
  >();

  const matchesPreview: Array<Record<string, unknown>> = [];

  for (let i = 0; i < numGames; i++) {
    const swapped = mirrorSides && i % 2 === 1;
    const seed = baseSeed + i * 17;
    const engine = new GameEngine({ rules: cfg, seed, recordEvents: false });

    let state;
    let logicalWinner: number | null;
    let ownerToLogical: [number, number];

    if (!swapped) {
      const b0 = createBot(params.p1_bot_id, seed + 1);
      const b1 = createBot(params.p2_bot_id, seed + 2);
      state = engine.playMatch(b0, b1, f1, f2);
      logicalWinner = state.winner;
      ownerToLogical = [0, 1];
    } else {
      const b0 = createBot(params.p2_bot_id, seed + 1);
      const b1 = createBot(params.p1_bot_id, seed + 2);
      state = engine.playMatch(b0, b1, f2, f1);
      logicalWinner = state.winner === null ? null : 1 - state.winner;
      ownerToLogical = [1, 0];
    }

    if (state.winner === 0) side0Wins++;
    else if (state.winner === 1) side1Wins++;

    if (logicalWinner === 0) p1Wins++;
    else if (logicalWinner === 1) p2Wins++;
    else draws++;

    totalRounds += state.round_num;

    for (const s of state.ships) {
      const li = ownerToLogical[s.owner_id];
      const bt = botTotals[li];
      bt.shots += s.stats.shots_fired;
      bt.hits += s.stats.hits;
      bt.glancing += s.stats.glancing_hits;
      bt.misses += s.stats.misses;
      bt.normal_dmg += s.stats.normal_damage_dealt;
      bt.ion_dmg += s.stats.ion_damage_dealt;
      if (s.destroyed) bt.ships_lost += 1;
      if (s.disabled) bt.ships_disabled += 1;

      const label = `P${li + 1} · ${s.template.ship_class}`;
      let cs = classStatsMap.get(label);
      if (!cs) {
        cs = {
          deployed: 0,
          survived: 0,
          disabled: 0,
          normal_dmg: 0,
          ion_dmg: 0,
          shots: 0,
          hits: 0,
        };
        classStatsMap.set(label, cs);
      }
      cs.deployed += 1;
      if (!s.destroyed) cs.survived += 1;
      if (s.disabled) cs.disabled += 1;
      cs.normal_dmg += s.stats.normal_damage_dealt;
      cs.ion_dmg += s.stats.ion_damage_dealt;
      cs.shots += s.stats.shots_fired;
      cs.hits += s.stats.hits;
    }

    if (i < 20) {
      matchesPreview.push({
        index: i + 1,
        seed,
        swapped,
        rounds: state.round_num,
        winner: logicalWinner,
        raw_winner: state.winner,
        finish_reason: state.finish_reason,
        p1_fleet: swapped ? f2 : f1,
        p2_fleet: swapped ? f1 : f2,
        p1_bot: swapped ? params.p2_bot_id : params.p1_bot_id,
        p2_bot: swapped ? params.p1_bot_id : params.p2_bot_id,
      });
    }
  }

  const sampleReplay = runMatch({
    p1_bot_id: params.p1_bot_id,
    p2_bot_id: params.p2_bot_id,
    p1_fleet_ids: f1,
    p2_fleet_ids: f2,
    rules: cfg,
    seed: baseSeed,
    record_events: true,
  });

  const classStats = Array.from(classStatsMap.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([label, v]) => ({ label, ...v }));

  return {
    num_games: numGames,
    mirror_sides: mirrorSides,
    p1_bot: params.p1_bot_id,
    p2_bot: params.p2_bot_id,
    p1_fleet: f1,
    p2_fleet: f2,
    rules: cfg.toDict(),
    p1_wins: p1Wins,
    p2_wins: p2Wins,
    draws,
    p1_winrate: roundTo((p1Wins / Math.max(1, numGames)) * 100.0, 1),
    p2_winrate: roundTo((p2Wins / Math.max(1, numGames)) * 100.0, 1),
    draw_rate: roundTo((draws / Math.max(1, numGames)) * 100.0, 1),
    avg_rounds: roundTo(totalRounds / Math.max(1, numGames), 2),
    side0_wins: side0Wins,
    side1_wins: side1Wins,
    bot_totals: botTotals,
    class_stats: classStats,
    matches_preview: matchesPreview,
    sample_replay: sampleReplay,
  };
}
