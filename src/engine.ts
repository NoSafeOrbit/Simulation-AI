import type { BaseBot } from "./bots/base.ts";
import {
  ESCORT_TARGET_TEMPLATE,
  FLEET_PRESETS,
  SHIP_TEMPLATES,
} from "./catalog.ts";
import {
  HEX_DIRS,
  SECTOR_TO_ARMOR_ZONE,
  SQRT3,
  clampToBounds,
  facingDiff,
  firstBlockerOnSegment,
  generateHexDisk,
  hasLineOfSight,
  hexAdd,
  hexDistance,
  hexEq,
  hexKey,
  hexToPixel,
  isInBounds,
  mod,
  parseHexKey,
  relativeSectors,
  type HexCoord,
} from "./hex_math.ts";
import {
  FighterSquadron,
  GameObservation,
  ModuleRuntime,
  Ship,
  type GameState,
  type MoveAction,
  type ShipTemplate,
  type ShipView,
  type ShotOption,
} from "./models.ts";
import { SeededRandom } from "./rng.ts";
import { RulesConfig } from "./rules_config.ts";

export function makeShip(
  shipId: string,
  name: string,
  template: ShipTemplate,
  ownerId: number,
  pos: HexCoord,
  facing: number,
): Ship {
  return new Ship({
    id: shipId,
    name,
    template,
    owner_id: ownerId,
    pos,
    facing,
    velocity: [0, 0],
    energy: template.energy_pool,
    ew_level: 0,
    armor: { ...template.armor },
    hull: template.max_hull,
    modules: template.modules.map((m) => new ModuleRuntime(m, m.max_hp)),
    weapons: template.weapons.map((w) => ({ spec: w, shots_fired_this_round: 0 })),
  });
}

function sortedAsteroids(asteroids: Set<string>): HexCoord[] {
  return Array.from(asteroids)
    .map(parseHexKey)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

export class GameEngine {
  rules: RulesConfig;
  rng: SeededRandom;
  recordEvents: boolean;
  escortTargetTemplate: ShipTemplate;

  constructor(options?: {
    rules?: RulesConfig | null;
    seed?: number | null;
    recordEvents?: boolean;
    escortTargetTemplate?: ShipTemplate | null;
  }) {
    this.rules = options?.rules ?? new RulesConfig();
    this.rng = new SeededRandom(options?.seed);
    this.recordEvents = options?.recordEvents ?? true;
    this.escortTargetTemplate =
      options?.escortTargetTemplate ?? ESCORT_TARGET_TEMPLATE;
  }

  createGame(
    p1FleetIds?: string[] | null,
    p2FleetIds?: string[] | null,
  ): GameState {
    const isEscort = this.rules.escort_mode === "escort";
    const f1 =
      p1FleetIds && p1FleetIds.length > 0
        ? p1FleetIds
        : [...FLEET_PRESETS.sniper_fleet_a.ships];
    const f2 =
      p2FleetIds && p2FleetIds.length > 0
        ? p2FleetIds
        : [...FLEET_PRESETS.sniper_fleet_a.ships];

    const dist = Math.max(4, this.rules.initial_distance);
    const halfL = Math.floor(dist / 2);
    const halfR = dist - halfL;

    const p1Positions: HexCoord[] = isEscort
      ? [
          [-halfL, -1],
          [-halfL, 1],
          [-halfL - 1, 0],
        ]
      : [
          [-halfL, -1],
          [-halfL, 0],
          [-halfL, 1],
        ];
    const p2Positions: HexCoord[] = [
      [halfR, -1],
      [halfR, 0],
      [halfR, 1],
    ];

    const ships: Ship[] = [];
    const squadrons: FighterSquadron[] = [];

    f1.forEach((tid, idx) => {
      const tpl = SHIP_TEMPLATES[tid];
      if (!tpl) {
        throw new Error(`Unknown ship template: ${tid}`);
      }
      let pos = p1Positions[idx % p1Positions.length];
      if (idx >= p1Positions.length) {
        pos = [-halfL - 1, idx - 2];
      }
      const sid = `p1_${idx + 1}_${tpl.id}`;
      const ship = makeShip(sid, `Ф1 · ${tpl.name}`, tpl, 0, pos, 2);
      ships.push(ship);
      if (tpl.has_hangar) {
        for (let sqI = 0; sqI < tpl.squadron_count; sqI++) {
          squadrons.push(
            new FighterSquadron({
              id: `${sid}_sq${sqI + 1}`,
              owner_id: 0,
              carrier_id: sid,
              state: "in_carrier",
              pos,
              ew_level: this.rules.fighter_ew,
            }),
          );
        }
      }
    });

    let escortTargetId: string | null = null;
    let escortDestination: HexCoord | null = null;
    if (isEscort) {
      const targetPos: HexCoord = [-halfL, 0];
      escortDestination = [halfR, 0];
      const targetTpl = this.escortTargetTemplate;
      escortTargetId = `p1_target_${targetTpl.id}`;
      const targetShip = makeShip(
        escortTargetId,
        `Ф1 · ${targetTpl.name}`,
        targetTpl,
        0,
        targetPos,
        2,
      );
      targetShip.velocity = [1, 0];
      ships.push(targetShip);
    }

    f2.forEach((tid, idx) => {
      const tpl = SHIP_TEMPLATES[tid];
      if (!tpl) {
        throw new Error(`Unknown ship template: ${tid}`);
      }
      let pos = p2Positions[idx % p2Positions.length];
      if (idx >= p2Positions.length) {
        pos = [halfR + 1, idx - 2];
      }
      const sid = `p2_${idx + 1}_${tpl.id}`;
      const ship = makeShip(sid, `Ф2 · ${tpl.name}`, tpl, 1, pos, 5);
      ships.push(ship);
      if (tpl.has_hangar) {
        for (let sqI = 0; sqI < tpl.squadron_count; sqI++) {
          squadrons.push(
            new FighterSquadron({
              id: `${sid}_sq${sqI + 1}`,
              owner_id: 1,
              carrier_id: sid,
              state: "in_carrier",
              pos,
              ew_level: this.rules.fighter_ew,
            }),
          );
        }
      }
    });

    let captureZones: HexCoord[] = [];
    if (!isEscort && this.rules.capture_zones_mode === "capture_zones") {
      const stepScale = Math.max(
        1,
        Math.min(2, Math.floor((this.rules.map_radius - 2) / 4)),
      );
      captureZones = [
        [0, 0],
        [stepScale, -2 * stepScale],
        [-stepScale, 2 * stepScale],
      ];
    }

    const asteroids = new Set<string>();
    if (this.rules.asteroids_mode === "enabled" && this.rules.asteroid_count > 0) {
      const excluded = new Set<string>([
        ...ships.map((s) => hexKey(s.pos)),
        ...captureZones.map(hexKey),
      ]);
      if (isEscort) {
        excluded.add(hexKey([-halfL + 1, 0]));
        excluded.add(hexKey([-halfL + 2, 0]));
        if (escortDestination) excluded.add(hexKey(escortDestination));
      }
      const spawnRadius = Math.max(1, this.rules.map_radius - 1);
      const candidates = generateHexDisk([0, 0], spawnRadius).filter(
        (h) => !excluded.has(hexKey(h)),
      );

      const [ax, ay] = hexToPixel([-halfL, 0], 1.0);
      const [bx, by] = hexToPixel([halfR, 0], 1.0);
      const abx = bx - ax;
      const aby = by - ay;
      const abLen2 = Math.max(1e-6, abx * abx + aby * aby);
      const abLen = Math.sqrt(abLen2);
      const corridorHalfWidth = 4.5 * SQRT3;

      const scored: Array<[number, HexCoord]> = [];
      for (const h of candidates) {
        const [px, py] = hexToPixel(h, 1.0);
        const apx = px - ax;
        const apy = py - ay;
        const t = (apx * abx + apy * aby) / abLen2;
        const perp = Math.abs(apx * aby - apy * abx) / abLen;
        const inCorridor = t >= 0.05 && t <= 0.95 && perp <= corridorHalfWidth;
        const weight = inCorridor ? 9.0 : 1.0;
        const u = Math.max(1e-12, this.rng.random());
        scored.push([-Math.log(u) / weight, h]);
      }

      scored.sort((a, b) => a[0] - b[0]);
      const astCoords: HexCoord[] = [];
      for (const [, h] of scored) {
        if (astCoords.length >= this.rules.asteroid_count) break;
        if (astCoords.every((existing) => hexDistance(h, existing) >= 3)) {
          astCoords.push(h);
          asteroids.add(hexKey(h));
        }
      }
    }

    return {
      round_num: 0,
      initiative_player: this.rules.first_round_starter,
      ships,
      squadrons,
      asteroids,
      capture_zones: captureZones,
      capture_scores: [0, 0],
      designated_by_team: [new Set<string>(), new Set<string>()],
      shot_targets_by_team: [new Set<string>(), new Set<string>()],
      suppressed_ships: new Set<string>(),
      escort_target_id: escortTargetId,
      escort_destination: escortDestination,
      escort_shield_used_this_round: false,
      escort_stall_rounds: 0,
      events: [],
      winner: null,
      finished: false,
      finish_reason: "",
    };
  }

  private log(state: GameState, event: Record<string, unknown>): void {
    if (!this.recordEvents) return;
    event.round = state.round_num;
    event.snapshot = this.snapshot(state);
    state.events.push(event);
  }

  private snapshot(state: GameState): Record<string, unknown> {
    return {
      ships: state.ships.map((s) => ({
        id: s.id,
        name: s.name,
        ship_class: s.template.ship_class,
        owner_id: s.owner_id,
        pos: [...s.pos],
        facing: s.facing,
        velocity: [...s.velocity],
        speed: hexDistance([0, 0], s.velocity),
        energy: s.energy,
        ew_level: s.ew_level,
        armor: { ...s.armor },
        hull: s.hull,
        max_hull: s.template.max_hull,
        modules: s.modules.map((m) => ({
          id: m.spec.id,
          name: m.spec.name,
          hp: m.hp,
          max_hp: m.spec.max_hp,
        })),
        destroyed: s.destroyed,
        disabled: s.disabled,
      })),
      squadrons: state.squadrons
        .filter((sq) => sq.state !== "destroyed")
        .map((sq) => ({
          id: sq.id,
          owner_id: sq.owner_id,
          carrier_id: sq.carrier_id,
          state: sq.state,
          pos: [...sq.pos],
          alive_count: sq.aliveCount,
          fighter_hps: [...sq.fighter_hps],
          repair_turns_left: sq.repair_turns_left,
        })),
      asteroids: sortedAsteroids(state.asteroids).map(([q, r]) => [q, r]),
      capture_zones: state.capture_zones.map(([q, r]) => [q, r]),
      capture_scores: [...state.capture_scores],
    };
  }

  buildObservation(
    state: GameState,
    playerId: number,
    phase: string,
  ): GameObservation {
    const shipViews = state.ships.map((s) => this.shipToView(s));
    const sqViews = state.squadrons.map((sq) => ({
      id: sq.id,
      owner_id: sq.owner_id,
      carrier_id: sq.carrier_id,
      state: sq.state,
      pos: sq.pos,
      alive_count: sq.aliveCount,
      ew_level: sq.ew_level,
      fighter_hps: [...sq.fighter_hps],
      repair_turns_left: sq.repair_turns_left,
    }));
    return new GameObservation({
      round_num: state.round_num,
      phase,
      player_id: playerId,
      map_radius: this.rules.map_radius,
      ships: shipViews,
      squadrons: sqViews,
      rules: this.rules.toDict() as unknown as Record<string, unknown>,
      asteroids: sortedAsteroids(state.asteroids),
      capture_zones: [...state.capture_zones],
      capture_scores: [state.capture_scores[0], state.capture_scores[1]],
      designated_targets: Array.from(state.designated_by_team[playerId] ?? []),
      escort_target_id: state.escort_target_id,
      escort_destination: state.escort_destination,
    });
  }

  private computeEscortTargetEw(state: GameState, target: Ship): number {
    const baseEw = this.maxAllowedEw(target);
    const umbrellaBonus = state.ships.filter(
      (s) =>
        s.owner_id === target.owner_id &&
        !s.template.is_escort_target &&
        s.isOperational &&
        hexDistance(s.pos, target.pos) <= 1,
    ).length;
    return baseEw + umbrellaBonus;
  }

  effectiveThrustAndManeuver(ship: Ship): [number, number] {
    const baseThrust = ship.template.thrust;
    const baseManeuver = ship.template.maneuverability;
    const mode = this.rules.module_damage_table_mode;
    if (mode === "off") return [baseThrust, baseManeuver];
    const eng = ship.getModule("engine");
    if (!eng) return [baseThrust, baseManeuver];
    if (eng.isDisabled) return [0, 0];
    if (mode === "two_stage_table" && eng.isDamaged) {
      return [Math.max(0, baseThrust - 1), baseManeuver];
    }
    return [baseThrust, baseManeuver];
  }

  private allowedThrustDirs(newFacing: number): HexCoord[] {
    if (this.rules.hex_flower_mode === "forward_arc_3_dirs") {
      return [
        HEX_DIRS[mod(newFacing, 6)],
        HEX_DIRS[mod(newFacing + 1, 6)],
        HEX_DIRS[mod(newFacing - 1, 6)],
      ];
    }
    return [...HEX_DIRS];
  }

  getLegalMoves(ship: Ship, state: GameState | null = null): MoveAction[] {
    if (ship.destroyed) return [];

    if (ship.disabled) {
      const nxt = hexAdd(ship.pos, ship.velocity);
      const velSpd = hexDistance([0, 0], ship.velocity);
      let hitsAsteroid = false;
      let asteroidPos: HexCoord | null = null;
      let hitsBorder = false;
      let finalPos = nxt;

      if (
        state !== null &&
        state.asteroids.size > 0 &&
        !hexEq(ship.velocity, [0, 0])
      ) {
        const hitAst = firstBlockerOnSegment(ship.pos, nxt, state.asteroids);
        if (hitAst !== null && isInBounds(hitAst, this.rules.map_radius)) {
          hitsAsteroid = true;
          asteroidPos = hitAst;
          finalPos = hitAst;
        } else if (!isInBounds(nxt, this.rules.map_radius)) {
          hitsBorder = true;
          finalPos = clampToBounds(nxt, this.rules.map_radius);
        }
      } else {
        hitsBorder = !isInBounds(nxt, this.rules.map_radius);
        finalPos = clampToBounds(nxt, this.rules.map_radius);
      }

      const stopOnCrash =
        hitsAsteroid ||
        (hitsBorder &&
          this.rules.boundary_and_stacking_mode === "border_damage_4x_speed");
      return [
        {
          new_velocity: stopOnCrash ? [0, 0] : ship.velocity,
          new_facing: ship.facing,
          thrust_spent: 0,
          afterburner_paid: false,
          extra_turn_cost: 0,
          total_energy_cost: 0,
          final_pos: finalPos,
          hits_border: hitsBorder,
          hits_asteroid: hitsAsteroid,
          asteroid_pos: asteroidPos,
          impact_speed: hitsAsteroid || hitsBorder ? Math.max(1, velSpd) : 0,
        },
      ];
    }

    const [maxThrust, effManeuver] = this.effectiveThrustAndManeuver(ship);
    const startV = ship.velocity;
    const startInRed = hexDistance([0, 0], startV) > ship.template.base_max_speed;

    const occupiedCounts = new Map<string, number>();
    if (state !== null) {
      for (const other of state.ships) {
        if (other.id !== ship.id && !other.destroyed) {
          const k = hexKey(other.pos);
          occupiedCounts.set(k, (occupiedCounts.get(k) ?? 0) + 1);
        }
      }
    }

    const seenKeys = new Map<string, MoveAction>();
    const velPathCache = new Map<
      string,
      {
        finalPos: HexCoord;
        hitsAsteroid: boolean;
        asteroidPos: HexCoord | null;
        hitsBorder: boolean;
        imp: number;
      }
    >();

    const otherTraitsEnabled = this.rules.faction_traits_mode === "enabled";
    const shipTraits = ship.template.faction_traits ?? [];
    const hasForcedPush = otherTraitsEnabled && shipTraits.includes("forced_push");
    const hasSlipstream = otherTraitsEnabled && shipTraits.includes("slipstream_turn");
    const maxPossibleManeuver =
      effManeuver + (hasForcedPush || hasSlipstream ? 1 : 0);

    for (let newFacing = 0; newFacing < 6; newFacing++) {
      const rot = facingDiff(ship.facing, newFacing);
      const minTurnCost =
        Math.max(0, rot - maxPossibleManeuver) * ship.template.extra_turn_cost;
      if (minTurnCost > ship.energy) continue;

      const allowedDirs = this.allowedThrustDirs(newFacing);

      const bestSteps = new Map<string, { vel: HexCoord; leftRed: boolean; steps: number }>();
      const startBfsKey = `${hexKey(startV)}|0`;
      bestSteps.set(startBfsKey, { vel: startV, leftRed: false, steps: 0 });
      const queue: Array<{ vel: HexCoord; leftRed: boolean; steps: number }> = [
        { vel: startV, leftRed: false, steps: 0 },
      ];
      let head = 0;

      while (head < queue.length) {
        const { vel, leftRed, steps } = queue[head++];
        if (steps >= maxThrust) continue;
        for (const d of allowedDirs) {
          const nv = hexAdd(vel, d);
          const nspd = hexDistance([0, 0], nv);
          if (nspd > ship.template.afterburner_max_speed) continue;
          const nxtLeftRed =
            leftRed || (startInRed && nspd <= ship.template.base_max_speed);
          const keyBfs = `${hexKey(nv)}|${nxtLeftRed ? 1 : 0}`;
          const prev = bestSteps.get(keyBfs);
          if (!prev || steps + 1 < prev.steps) {
            const entry = { vel: nv, leftRed: nxtLeftRed, steps: steps + 1 };
            bestSteps.set(keyBfs, entry);
            queue.push(entry);
          }
        }
      }

      for (const { vel, leftRed, steps: thrustSteps } of bestSteps.values()) {
        const newSpd = hexDistance([0, 0], vel);
        let bonusManeuver = 0;
        if (hasForcedPush && thrustSteps >= 2) bonusManeuver += 1;
        if (hasSlipstream && newSpd >= 3) bonusManeuver += 1;
        const turnCost =
          Math.max(0, rot - (effManeuver + bonusManeuver)) *
          ship.template.extra_turn_cost;

        const endInRed = newSpd > ship.template.base_max_speed;
        let needsAb = false;
        let abCost = 0;
        if (
          endInRed &&
          (!startInRed || leftRed || !this.rules.stay_in_red_zone_free)
        ) {
          needsAb = true;
          abCost = hasForcedPush
            ? Math.max(0, ship.template.afterburner_cost - 1)
            : ship.template.afterburner_cost;
        }

        const totalCost = turnCost + thrustSteps + abCost;
        if (totalCost > ship.energy) continue;

        const velK = hexKey(vel);
        let cached = velPathCache.get(velK);
        if (!cached) {
          const rawPos = hexAdd(ship.pos, vel);
          const velSpd = hexDistance([0, 0], vel);
          let hitsAsteroid = false;
          let asteroidPos: HexCoord | null = null;
          let hitsBorder = false;
          let finalPos = rawPos;

          if (state !== null && state.asteroids.size > 0 && !hexEq(vel, [0, 0])) {
            const hitAst = firstBlockerOnSegment(ship.pos, rawPos, state.asteroids);
            if (hitAst !== null && isInBounds(hitAst, this.rules.map_radius)) {
              hitsAsteroid = true;
              asteroidPos = hitAst;
              finalPos = hitAst;
            } else if (!isInBounds(rawPos, this.rules.map_radius)) {
              hitsBorder = true;
              finalPos = clampToBounds(rawPos, this.rules.map_radius);
            }
          } else {
            hitsBorder = !isInBounds(rawPos, this.rules.map_radius);
            finalPos = clampToBounds(rawPos, this.rules.map_radius);
          }

          const imp = hitsAsteroid || hitsBorder ? Math.max(1, velSpd) : 0;
          cached = { finalPos, hitsAsteroid, asteroidPos, hitsBorder, imp };
          velPathCache.set(velK, cached);
        }

        const { finalPos, hitsAsteroid, asteroidPos, hitsBorder, imp } = cached;
        if (
          state !== null &&
          (occupiedCounts.get(hexKey(finalPos)) ?? 0) >= this.rules.max_ships_per_hex
        ) {
          continue;
        }

        const stopOnCrash =
          hitsAsteroid ||
          (hitsBorder &&
            this.rules.boundary_and_stacking_mode === "border_damage_4x_speed");
        const actionVel: HexCoord = stopOnCrash ? [0, 0] : vel;
        const act: MoveAction = {
          new_velocity: actionVel,
          new_facing: newFacing,
          thrust_spent: thrustSteps,
          afterburner_paid: needsAb,
          extra_turn_cost: turnCost,
          total_energy_cost: totalCost,
          final_pos: finalPos,
          hits_border: hitsBorder,
          hits_asteroid: hitsAsteroid,
          asteroid_pos: asteroidPos,
          impact_speed: imp,
        };
        const k = `${hexKey(act.new_velocity)}|${act.new_facing}|${hexKey(act.final_pos)}|${act.hits_asteroid ? 1 : 0}|${act.hits_border ? 1 : 0}`;
        const existing = seenKeys.get(k);
        if (!existing || act.total_energy_cost < existing.total_energy_cost) {
          seenKeys.set(k, act);
        }
      }
    }

    if (seenKeys.size === 0 && state !== null) {
      return this.getLegalMoves(ship, null);
    }

    return Array.from(seenKeys.values());
  }

  maxAllowedEw(ship: Ship): number {
    const baseEw = ship.template.max_ew;
    const mode = this.rules.module_damage_table_mode;
    if (mode === "off") return baseEw;
    const ewMod = ship.getModule("ew");
    if (!ewMod) return baseEw;
    if (ewMod.isDisabled) {
      return mode === "two_stage_table" ? Math.max(0, baseEw - 2) : 0;
    }
    if (mode === "two_stage_table" && ewMod.isDamaged) {
      return Math.max(0, baseEw - 1);
    }
    return baseEw;
  }

  effectiveEwCosts(ship: Ship): number[] {
    const maxSlots = ship.template.max_ew;
    const mode = this.rules.ew_cost_mode;
    let costs: number[];
    if (mode === "standard_1_1_2_2") costs = [1, 1, 2, 2].slice(0, maxSlots);
    else if (mode === "flat_2_per_level") costs = new Array(maxSlots).fill(2);
    else if (mode === "gradual_1_2_2_3") costs = [1, 2, 2, 3].slice(0, maxSlots);
    else costs = [...ship.template.ew_costs];

    if (
      this.rules.faction_traits_mode === "enabled" &&
      (ship.template.faction_traits ?? []).includes("spectral_shield") &&
      costs.length > 0
    ) {
      costs[0] = 0;
    }
    return costs;
  }

  maxAffordableEw(ship: Ship): number {
    if (ship.destroyed || ship.disabled) return 0;
    const cap = this.maxAllowedEw(ship);
    let spent = 0;
    let lvl = 0;
    for (const cost of this.effectiveEwCosts(ship)) {
      if (lvl >= cap) break;
      if (spent + cost <= ship.energy) {
        spent += cost;
        lvl++;
      } else {
        break;
      }
    }
    return lvl;
  }

  ewCostForLevel(ship: Ship, targetLevel: number): number {
    return this.effectiveEwCosts(ship)
      .slice(0, targetLevel)
      .reduce((a, b) => a + b, 0);
  }

  sensorDifficultyPenalty(ship: Ship): number {
    const mode = this.rules.module_damage_table_mode;
    if (mode === "off") return 0;
    const sen = ship.getModule("sensors");
    if (!sen) return 0;
    if (sen.isDisabled) return mode === "two_stage_table" ? 2 : 1;
    if (mode === "two_stage_table" && sen.isDamaged) return 1;
    return 0;
  }

  getValidShots(state: GameState, ship: Ship): ShotOption[] {
    if (!ship.isOperational) return [];
    const weaponsMod = ship.getModule("weapons");
    const mode = this.rules.module_damage_table_mode;
    let weaponSpreadPenalty = 0;
    let weaponExtraEnergy = 0;

    if (mode !== "off" && weaponsMod) {
      if (weaponsMod.isDisabled) {
        const totalFired = ship.weapons.reduce(
          (acc, w) => acc + w.shots_fired_this_round,
          0,
        );
        if (totalFired >= 1) return [];
        weaponExtraEnergy = 1;
      } else if (mode === "two_stage_table" && weaponsMod.isDamaged) {
        weaponSpreadPenalty = 1;
      }
    }

    const sensorPenalty = this.sensorDifficultyPenalty(ship);
    const options: ShotOption[] = [];
    const enemies = state.ships.filter(
      (s) => s.owner_id !== ship.owner_id && !s.destroyed,
    );
    const enemySquads = state.squadrons.filter(
      (sq) =>
        sq.owner_id !== ship.owner_id &&
        sq.state === "deployed" &&
        sq.aliveCount > 0,
    );

    const losCache = new Map<string, boolean>();
    const checkLos = (pos: HexCoord): boolean => {
      if (state.asteroids.size === 0) return true;
      const k = hexKey(pos);
      const cached = losCache.get(k);
      if (cached !== undefined) return cached;
      const res = hasLineOfSight(ship.pos, pos, state.asteroids);
      losCache.set(k, res);
      return res;
    };

    const astList = sortedAsteroids(state.asteroids);

    ship.weapons.forEach((wRt, wIdx) => {
      if (ship.disabled_weapon_index === wIdx) return;
      const spec = wRt.spec;
      const shotCost = spec.energy_cost + weaponExtraEnergy;
      const maxShots =
        this.rules.weapon_multishot_mode === "single_shot_only"
          ? 1
          : spec.max_shots_per_round;
      if (wRt.shots_fired_this_round >= maxShots) return;
      if (ship.energy < shotCost) return;

      const traitsEnabled = this.rules.sniper_faction_traits_mode === "enabled";
      const otherTraitsEnabled = this.rules.faction_traits_mode === "enabled";
      const shipTraits = ship.template.faction_traits ?? [];
      const shipSpeed = hexDistance([0, 0], ship.velocity);

      const hasSwarmInterference =
        otherTraitsEnabled &&
        enemySquads.some((sq) => {
          if (hexDistance(ship.pos, sq.pos) > 1) return false;
          const carrier = state.ships.find((c) => c.id === sq.carrier_id);
          return (carrier?.template.faction_traits ?? []).includes("swarm_interference");
        });
      const swarmPenalty = hasSwarmInterference ? 1 : 0;
      const suppressionPenalty =
        otherTraitsEnabled && state.suppressed_ships.has(ship.id) ? 1 : 0;

      for (const target of enemies) {
        const dist = hexDistance(ship.pos, target.pos);
        if (dist > spec.range_max) continue;
        const firingSecs = relativeSectors(ship.pos, ship.facing, target.pos);
        const legalFiring = firingSecs.filter((sec) =>
          spec.firing_sectors.includes(sec),
        );
        if (legalFiring.length === 0) continue;
        if (!checkLos(target.pos)) continue;
        const chosenFireSec = legalFiring[0];

        const hitSecs = relativeSectors(target.pos, target.facing, ship.pos);
        const targetSpd = hexDistance([0, 0], target.velocity);
        const spdMod =
          targetSpd >= this.rules.high_speed_threshold
            ? this.rules.high_speed_evasion_bonus
            : 0;
        const stabilizationBonus =
          traitsEnabled &&
          shipTraits.includes("optical_stabilization") &&
          ship.thrust_spent_this_round <= 1 &&
          dist >= 5
            ? 1
            : 0;
        const designationBonus =
          traitsEnabled && state.designated_by_team[ship.owner_id]?.has(target.id)
            ? 1
            : 0;
        const pointBlankBonus =
          otherTraitsEnabled &&
          shipTraits.includes("point_blank_barrage") &&
          dist <= 2
            ? 1
            : 0;
        const siegeBonus =
          otherTraitsEnabled &&
          shipTraits.includes("siege_battery") &&
          state.shot_targets_by_team[ship.owner_id]?.has(target.id)
            ? 1
            : 0;
        const broadsideBonus =
          otherTraitsEnabled &&
          shipTraits.includes("broadside_salvo") &&
          shipSpeed >= 2 &&
          ["НП", "КП", "КЛ", "НЛ"].includes(chosenFireSec)
            ? 1
            : 0;

        const effectiveTargetEw = target.template.is_escort_target
          ? this.computeEscortTargetEw(state, target)
          : target.ew_level;

        const rawDiff = Math.max(
          1,
          spec.spread +
            weaponSpreadPenalty +
            effectiveTargetEw +
            spdMod +
            sensorPenalty +
            swarmPenalty +
            suppressionPenalty -
            stabilizationBonus -
            designationBonus -
            pointBlankBonus -
            siegeBonus -
            broadsideBonus,
        );
        const effDiff =
          this.rules.hit_difficulty_cap > 0
            ? Math.min(this.rules.hit_difficulty_cap, rawDiff)
            : rawDiff;

        for (const hsec of hitSecs) {
          options.push({
            weapon_index: wIdx,
            weapon_id: spec.id,
            target_id: target.id,
            target_kind: "ship",
            chosen_target_sector: hsec,
            chosen_firing_sector: chosenFireSec,
            distance: dist,
            difficulty: rawDiff,
            effective_difficulty: effDiff,
            energy_cost: shotCost,
            target_pos: null,
          });
        }
      }

      if (spec.kind === "normal") {
        for (const sq of enemySquads) {
          const dist = hexDistance(ship.pos, sq.pos);
          if (dist > spec.range_max) continue;
          const firingSecs = relativeSectors(ship.pos, ship.facing, sq.pos);
          const legalFiring = firingSecs.filter((sec) =>
            spec.firing_sectors.includes(sec),
          );
          if (legalFiring.length === 0) continue;
          if (!checkLos(sq.pos)) continue;

          const sqStabBonus =
            traitsEnabled &&
            shipTraits.includes("optical_stabilization") &&
            ship.thrust_spent_this_round <= 1 &&
            dist >= 5
              ? 1
              : 0;
          const sqBroadsideBonus =
            otherTraitsEnabled &&
            shipTraits.includes("broadside_salvo") &&
            shipSpeed >= 2 &&
            ["НП", "КП", "КЛ", "НЛ"].includes(legalFiring[0])
              ? 1
              : 0;
          const rawDiff = Math.max(
            1,
            spec.spread +
              weaponSpreadPenalty +
              sq.ew_level +
              sensorPenalty +
              suppressionPenalty -
              sqStabBonus -
              sqBroadsideBonus,
          );
          const effDiff =
            this.rules.hit_difficulty_cap > 0
              ? Math.min(this.rules.hit_difficulty_cap, rawDiff)
              : rawDiff;

          options.push({
            weapon_index: wIdx,
            weapon_id: spec.id,
            target_id: sq.id,
            target_kind: "squadron",
            chosen_target_sector: "Н",
            chosen_firing_sector: legalFiring[0],
            distance: dist,
            difficulty: rawDiff,
            effective_difficulty: effDiff,
            energy_cost: shotCost,
            target_pos: null,
          });
        }
      }

      for (const ast of astList) {
        const dist = hexDistance(ship.pos, ast);
        if (dist === 0 || dist > spec.range_max) continue;
        const firingSecs = relativeSectors(ship.pos, ship.facing, ast);
        const legalFiring = firingSecs.filter((sec) =>
          spec.firing_sectors.includes(sec),
        );
        if (legalFiring.length === 0) continue;
        if (!checkLos(ast)) continue;

        options.push({
          weapon_index: wIdx,
          weapon_id: spec.id,
          target_id: `${ast[0]},${ast[1]}`,
          target_kind: "asteroid",
          chosen_target_sector: "Н",
          chosen_firing_sector: legalFiring[0],
          distance: dist,
          difficulty: 0,
          effective_difficulty: 0,
          energy_cost: shotCost,
          target_pos: ast,
        });
      }
    });

    return options;
  }

  applyNormalDamageToShip(
    target: Ship,
    sector: string,
    dmg: number,
  ): [string, number, number, string[], number] {
    const zone = SECTOR_TO_ARMOR_ZONE[sector];
    const hasBulkheads =
      this.rules.faction_traits_mode === "enabled" &&
      (target.template.faction_traits ?? []).includes("reinforced_bulkheads") &&
      target.bulkhead_hits_this_round < 2 &&
      !target.afterburner_used_this_round &&
      hexDistance([0, 0], target.velocity) <= target.template.base_max_speed;
    const bulkheadAbsorbed = hasBulkheads && dmg > 0 ? Math.min(dmg, 1) : 0;
    if (bulkheadAbsorbed > 0) {
      target.bulkhead_hits_this_round += 1;
    }
    const remAfterBulkhead = dmg - bulkheadAbsorbed;

    const armorBefore = target.armor[zone] ?? 0;
    const armorSpent = Math.min(armorBefore, remAfterBulkhead);
    target.armor[zone] = armorBefore - armorSpent;
    const absorbed = armorSpent + bulkheadAbsorbed;
    let rem = remAfterBulkhead - armorSpent;

    let modDmgTotal = 0;
    const damagedMods: string[] = [];
    if (this.rules.normal_damage_through_modules && rem > 0) {
      for (const modItem of target.modules) {
        if (modItem.hp > 0 && modItem.spec.sectors.includes(sector)) {
          const take = Math.min(modItem.hp, rem);
          modItem.hp -= take;
          rem -= take;
          modDmgTotal += take;
          damagedMods.push(`${modItem.spec.name} (-${take})`);
          if (
            modItem.spec.id === "reactor" &&
            modItem.hp <= 0 &&
            this.rules.reactor_zero_rule === "disable_ship"
          ) {
            target.disabled = true;
          }
          if (rem <= 0) break;
        }
      }
    }

    const hullDmg = rem;
    target.hull = Math.max(0, target.hull - hullDmg);
    target.stats.damage_taken_armor += absorbed;
    target.stats.damage_taken_hull += hullDmg;
    if (target.hull <= 0) {
      target.destroyed = true;
    }
    return [zone, absorbed, modDmgTotal, damagedMods, hullDmg];
  }

  resolveShot(
    state: GameState,
    attacker: Ship,
    shot: ShotOption,
  ): Record<string, unknown> {
    const wRt = attacker.weapons[shot.weapon_index];
    const spec = wRt.spec;

    attacker.energy -= shot.energy_cost;
    wRt.shots_fired_this_round += 1;
    attacker.stats.shots_fired += 1;

    if (shot.target_kind === "asteroid") {
      attacker.stats.hits += 1;
      const astPos = shot.target_pos;
      if (astPos !== null) {
        state.asteroids.delete(hexKey(astPos));
      }
      const detailAst: Record<string, unknown> = {
        type: "shot",
        attacker_id: attacker.id,
        attacker_name: attacker.name,
        weapon_name: spec.name,
        weapon_kind: spec.kind,
        target_id: shot.target_id,
        target_kind: "asteroid",
        target_pos: astPos ? [...astPos] : null,
        target_sector: "Н",
        distance: shot.distance,
        roll: 10,
        difficulty: 0,
        effective_difficulty: 0,
        outcome: "hit",
        raw_damage: spec.damage,
        armor_absorbed: 0,
        hull_damage: 0,
        ion_module: null,
        ion_damage: 0,
        target_destroyed: true,
        asteroid_destroyed: true,
      };
      this.log(state, detailAst);
      return detailAst;
    }

    const roll = this.rng.randint(1, 10);
    const effDiff = shot.effective_difficulty;

    const otherTraitsEnabled = this.rules.faction_traits_mode === "enabled";
    const attackerTraits = attacker.template.faction_traits ?? [];
    let bonusDmg = 0;
    if (otherTraitsEnabled && spec.kind === "normal" && shot.target_kind === "ship") {
      if (attackerTraits.includes("point_blank_barrage") && shot.distance <= 2) {
        bonusDmg += 1;
      }
      if (
        attackerTraits.includes("broadside_salvo") &&
        hexDistance([0, 0], attacker.velocity) >= 2 &&
        ["НП", "КП", "КЛ", "НЛ"].includes(shot.chosen_firing_sector)
      ) {
        bonusDmg += 1;
      }
    }

    const baseShotDmg = spec.damage + bonusDmg;
    let outcome: "hit" | "glancing" | "miss";
    let dmg: number;
    if (roll === 10) {
      outcome = "hit";
      dmg = baseShotDmg;
    } else if (roll === 1) {
      outcome = "miss";
      dmg = 0;
    } else if (roll >= effDiff) {
      outcome = "hit";
      dmg = baseShotDmg;
    } else if (roll >= effDiff - 2) {
      outcome = "glancing";
      dmg = Math.floor(baseShotDmg / 2);
    } else {
      outcome = "miss";
      dmg = 0;
    }

    if (shot.target_kind === "ship" && outcome !== "miss") {
      state.shot_targets_by_team[attacker.owner_id]?.add(shot.target_id);
    }

    if (outcome === "hit") attacker.stats.hits += 1;
    else if (outcome === "glancing") attacker.stats.glancing_hits += 1;
    else attacker.stats.misses += 1;

    const detail: Record<string, unknown> = {
      type: "shot",
      attacker_id: attacker.id,
      attacker_name: attacker.name,
      weapon_name: spec.name,
      weapon_kind: spec.kind,
      target_id: shot.target_id,
      target_kind: shot.target_kind,
      target_sector: shot.chosen_target_sector,
      distance: shot.distance,
      roll,
      difficulty: shot.difficulty,
      effective_difficulty: effDiff,
      outcome,
      raw_damage: dmg,
      armor_absorbed: 0,
      hull_damage: 0,
      ion_module: null,
      ion_damage: 0,
      target_destroyed: false,
    };

    if (dmg <= 0) {
      this.log(state, detail);
      return detail;
    }

    if (shot.target_kind === "ship") {
      const target = state.ships.find((s) => s.id === shot.target_id)!;
      if (spec.kind === "normal") {
        let actualTarget = target;
        if (
          this.rules.escort_mode === "escort" &&
          target.template.is_escort_target &&
          !state.escort_shield_used_this_round &&
          this.escortLivingShieldHook
        ) {
          const shieldShip = this.escortLivingShieldHook(
            state,
            target,
            dmg,
            shot.chosen_target_sector,
          );
          if (shieldShip) {
            state.escort_shield_used_this_round = true;
            actualTarget = shieldShip;
            detail.shielded_by = shieldShip.name;
            detail.shielded_from_id = target.id;
          }
        }
        attacker.stats.normal_damage_dealt += dmg;
        const [zone, absorbed, modDmg, modList, hullDmg] =
          this.applyNormalDamageToShip(actualTarget, shot.chosen_target_sector, dmg);
        detail.armor_zone = zone;
        detail.armor_absorbed = absorbed;
        detail.module_damage = modDmg;
        detail.damaged_modules = modList;
        detail.hull_damage = hullDmg;
        detail.target_destroyed = actualTarget.destroyed;
        detail.target_disabled = actualTarget.disabled;
      } else {
        attacker.stats.ion_damage_dealt += dmg;
        target.stats.ion_damage_taken += dmg;
        let hitMod: ModuleRuntime | null = null;
        for (const modItem of target.modules) {
          if (
            modItem.hp > 0 &&
            modItem.spec.sectors.includes(shot.chosen_target_sector)
          ) {
            hitMod = modItem;
            break;
          }
        }
        if (hitMod !== null) {
          const actualIon = Math.min(hitMod.hp, dmg);
          hitMod.hp -= actualIon;
          detail.ion_module = hitMod.spec.name;
          detail.ion_damage = actualIon;
          detail.module_disabled = hitMod.hp === 0;
          if (hitMod.spec.id === "reactor" && hitMod.hp <= 0) {
            if (this.rules.reactor_zero_rule === "disable_ship") {
              target.disabled = true;
              detail.target_disabled = true;
            }
          }
        } else {
          detail.ion_module = "Нет целых модулей в секторе";
        }
        if (
          otherTraitsEnabled &&
          attackerTraits.includes("system_suppression")
        ) {
          state.suppressed_ships.add(shot.target_id);
          target.energy_drain_next_round = Math.min(3, target.energy_drain_next_round + 2);
          detail.target_suppressed = true;
        }
      }
      if (
        this.rules.sniper_faction_traits_mode === "enabled" &&
        attackerTraits.includes("target_designation")
      ) {
        state.designated_by_team[attacker.owner_id].add(shot.target_id);
        detail.target_designated = true;
      }
    } else {
      const sq = state.squadrons.find((q) => q.id === shot.target_id)!;
      attacker.stats.normal_damage_dealt += dmg;
      const killed = this.applyDamageToSquadron(sq, dmg);
      attacker.stats.fighters_killed += killed;
      detail.fighters_killed = killed;
      detail.target_destroyed = sq.state === "destroyed";
    }

    this.log(state, detail);
    return detail;
  }

  applyDamageToSquadron(sq: FighterSquadron, dmg: number): number {
    if (dmg <= 0 || sq.state === "destroyed") return 0;
    let killed = 0;
    for (let i = 0; i < sq.fighter_hps.length; i++) {
      const hp = sq.fighter_hps[i];
      if (hp > 0) {
        const newHp = Math.max(0, hp - dmg);
        sq.fighter_hps[i] = newHp;
        if (newHp === 0) killed = 1;
        break;
      }
    }
    if (sq.aliveCount === 0) {
      sq.state = "destroyed";
    }
    return killed;
  }

  private resolveFighterAttack(
    state: GameState,
    sq: FighterSquadron,
    target: Ship,
  ): Record<string, unknown> {
    sq.attacked_this_round = true;
    const spread = 3;
    const targetSpd = hexDistance([0, 0], target.velocity);
    const spdMod =
      targetSpd >= this.rules.high_speed_threshold
        ? this.rules.high_speed_evasion_bonus
        : 0;
    const rawDiff = spread + target.ew_level + spdMod;
    const effDiff =
      this.rules.hit_difficulty_cap > 0
        ? Math.min(this.rules.hit_difficulty_cap, rawDiff)
        : rawDiff;

    const roll = this.rng.randint(1, 10);
    const baseDmg = 2 * sq.aliveCount;
    let outcome: "hit" | "glancing" | "miss";
    let dmg: number;
    if (roll === 10 || (roll !== 1 && roll >= effDiff)) {
      outcome = "hit";
      dmg = baseDmg;
    } else if (roll !== 1 && roll >= effDiff - 2) {
      outcome = "glancing";
      dmg = Math.floor(baseDmg / 2);
    } else {
      outcome = "miss";
      dmg = 0;
    }

    const hitSecs = relativeSectors(target.pos, target.facing, sq.pos);
    let chosenSec = hitSecs[0];
    let minArmor = target.armor[SECTOR_TO_ARMOR_ZONE[chosenSec]] ?? 0;
    for (let i = 1; i < hitSecs.length; i++) {
      const a = target.armor[SECTOR_TO_ARMOR_ZONE[hitSecs[i]]] ?? 0;
      if (a < minArmor) {
        minArmor = a;
        chosenSec = hitSecs[i];
      }
    }
    let zone = SECTOR_TO_ARMOR_ZONE[chosenSec];

    let absorbed = 0;
    let modDmg = 0;
    let modList: string[] = [];
    let hullDmg = 0;
    if (dmg > 0) {
      [zone, absorbed, modDmg, modList, hullDmg] = this.applyNormalDamageToShip(
        target,
        chosenSec,
        dmg,
      );
    }

    const carrier = state.ships.find((s) => s.id === sq.carrier_id);
    if (carrier) {
      carrier.stats.shots_fired += 1;
      if (outcome === "hit") carrier.stats.hits += 1;
      else if (outcome === "glancing") carrier.stats.glancing_hits += 1;
      else carrier.stats.misses += 1;
      carrier.stats.normal_damage_dealt += dmg;
    }

    const ev: Record<string, unknown> = {
      type: "fighter_attack",
      squadron_id: sq.id,
      owner_id: sq.owner_id,
      target_id: target.id,
      target_name: target.name,
      target_sector: chosenSec,
      armor_zone: zone,
      roll,
      difficulty: rawDiff,
      effective_difficulty: effDiff,
      outcome,
      raw_damage: dmg,
      armor_absorbed: absorbed,
      module_damage: modDmg,
      damaged_modules: modList,
      hull_damage: hullDmg,
      target_destroyed: target.destroyed,
    };
    this.log(state, ev);
    return ev;
  }

  private escortLivingShieldHook:
    | ((
        state: GameState,
        target: Ship,
        incomingDmg: number,
        targetSector: string,
      ) => Ship | null)
    | null = null;

  private moveEscortTarget(state: GameState, defenderBot: BaseBot): void {
    const target = state.ships.find(
      (s) => s.id === state.escort_target_id && !s.destroyed,
    );
    if (!target || !state.escort_destination) return;
    target.moved_this_round = true;

    const eng = target.getModule("engine");
    if (eng && eng.isDisabled) {
      state.escort_stall_rounds += 1;
      this.log(state, {
        type: "move",
        ship_id: target.id,
        ship_name: target.name,
        owner_id: target.owner_id,
        from_pos: [...target.pos],
        to_pos: [...target.pos],
        old_velocity: [...target.velocity],
        new_velocity: [0, 0],
        old_facing: target.facing,
        new_facing: target.facing,
        thrust_spent: 0,
        afterburner: false,
        energy_cost: 0,
      });
      // Reboot engine to half HP (min 2) after stalling for 1 round
      eng.hp = Math.max(2, Math.floor(eng.spec.max_hp / 2));
      return;
    }

    let steps = 1;
    let boostCost = 0;
    const canBoost = !eng || !eng.isDamaged;
    if (canBoost) {
      const eligible = state.ships.filter(
        (s) =>
          s.owner_id === 0 &&
          !s.template.is_escort_target &&
          s.isOperational &&
          s.energy >= 4 &&
          hexDistance(s.pos, target.pos) <= 1,
      );
      if (eligible.length > 0) {
        const obs = this.buildObservation(state, 0, "escort_boost");
        const chosen = defenderBot.chooseEscortBoost(
          obs,
          this.shipToView(target),
          eligible.map((s) => this.shipToView(s)),
        );
        const booster = chosen ? eligible.find((e) => e.id === chosen.id) : null;
        if (booster && booster.energy >= 4) {
          booster.energy -= 4;
          steps = 2;
          boostCost = 4;
        }
      }
    }

    const oldPos: HexCoord = [...target.pos];
    for (let i = 0; i < steps; i++) {
      const nextPos = hexAdd(target.pos, [1, 0]);
      if (!isInBounds(nextPos, this.rules.map_radius)) break;
      if (state.asteroids.has(hexKey(nextPos))) {
        break;
      }
      target.pos = nextPos;
      if (hexEq(target.pos, state.escort_destination)) {
        break;
      }
    }
    const movedSteps = hexDistance(oldPos, target.pos);
    target.velocity = [Math.max(1, movedSteps), 0];

    this.log(state, {
      type: "move",
      ship_id: target.id,
      ship_name: target.name,
      owner_id: target.owner_id,
      from_pos: oldPos,
      to_pos: [...target.pos],
      old_velocity: [1, 0],
      new_velocity: [...target.velocity],
      old_facing: target.facing,
      new_facing: target.facing,
      thrust_spent: 0,
      afterburner: steps === 2,
      energy_cost: boostCost,
    });

    if (hexEq(target.pos, state.escort_destination)) {
      state.finished = true;
      state.winner = 0;
      state.finish_reason = "escort_reached_goal";
    }
  }

  private checkVictory(state: GameState): void {
    if (this.rules.escort_mode === "escort") {
      const target = state.ships.find((s) => s.id === state.escort_target_id);
      if (!target || target.destroyed) {
        state.finished = true;
        state.winner = 1;
        state.finish_reason = "escort_target_destroyed";
        return;
      }
      if (state.escort_destination && hexEq(target.pos, state.escort_destination)) {
        state.finished = true;
        state.winner = 0;
        state.finish_reason = "escort_reached_goal";
        return;
      }
      const attackerOperational = state.ships.some(
        (s) => s.owner_id === 1 && s.isOperational,
      );
      if (!attackerOperational) {
        state.finished = true;
        state.winner = 0;
        state.finish_reason = "escort_attackers_eliminated";
        return;
      }
      return;
    }

    const p0Alive = state.ships.some((s) => s.owner_id === 0 && !s.destroyed);
    const p1Alive = state.ships.some((s) => s.owner_id === 1 && !s.destroyed);

    if (!p0Alive && !p1Alive) {
      state.finished = true;
      state.winner = null;
      state.finish_reason = "mutual_destruction";
    } else if (!p1Alive) {
      state.finished = true;
      state.winner = 0;
      state.finish_reason = "all_enemy_ships_destroyed";
    } else if (!p0Alive) {
      state.finished = true;
      state.winner = 1;
      state.finish_reason = "all_enemy_ships_destroyed";
    } else {
      const p0Op = state.ships.some((s) => s.owner_id === 0 && s.isOperational);
      const p1Op = state.ships.some((s) => s.owner_id === 1 && s.isOperational);
      if (!p0Op && !p1Op) {
        state.finished = true;
        state.winner = null;
        state.finish_reason = "all_ships_disabled";
      }
    }
  }

  playMatch(
    bot0: BaseBot,
    bot1: BaseBot,
    p1FleetIds?: string[] | null,
    p2FleetIds?: string[] | null,
  ): GameState {
    const state = this.createGame(p1FleetIds, p2FleetIds);
    const bots = [bot0, bot1];

    const isEscort = this.rules.escort_mode === "escort";
    const effectiveMaxRounds = isEscort
      ? Math.max(this.rules.max_rounds, 20)
      : this.rules.max_rounds;

    this.escortLivingShieldHook = isEscort
      ? (st, tgt, incomingDmg, targetSector) => {
          const eligible = st.ships.filter(
            (s) =>
              s.owner_id === 0 &&
              !s.template.is_escort_target &&
              s.isOperational &&
              hexDistance(s.pos, tgt.pos) <= 1,
          );
          if (eligible.length === 0) return null;
          const obs = this.buildObservation(st, 0, "escort_shield");
          const chosen = bots[0].chooseEscortLivingShield(
            obs,
            this.shipToView(tgt),
            incomingDmg,
            targetSector,
            eligible.map((s) => this.shipToView(s)),
          );
          return chosen ? eligible.find((s) => s.id === chosen.id) ?? null : null;
        }
      : null;

    this.log(state, { type: "match_start", message: "Начало симуляции боя" });

    while (!state.finished && state.round_num < effectiveMaxRounds) {
      state.round_num += 1;
      const starter =
        this.rules.initiative_mode === "alternate_each_round"
          ? mod(this.rules.first_round_starter + state.round_num - 1, 2)
          : this.rules.first_round_starter;
      state.initiative_player = starter;

      // 1. Remove fighters whose carrier was destroyed & tick repairs
      const aliveCarriers = new Set(
        state.ships.filter((s) => !s.destroyed).map((s) => s.id),
      );
      for (const sq of state.squadrons) {
        if (sq.state !== "destroyed" && !aliveCarriers.has(sq.carrier_id)) {
          sq.state = "destroyed";
        } else if (sq.state === "repairing") {
          sq.repair_turns_left = Math.max(0, sq.repair_turns_left - 1);
          if (sq.repair_turns_left === 0) {
            sq.fighter_hps = [2, 2, 2];
            sq.state = "in_carrier";
          }
        }
        sq.moved_this_round = false;
        sq.attacked_this_round = false;
      }

      state.designated_by_team[0].clear();
      state.designated_by_team[1].clear();
      state.shot_targets_by_team[0].clear();
      state.shot_targets_by_team[1].clear();
      state.suppressed_ships.clear();
      state.escort_shield_used_this_round = false;

      // 2. Replenish ship energy pools
      for (const s of state.ships) {
        if (s.destroyed) continue;
        s.moved_this_round = false;
        s.activated_this_round = false;
        s.afterburner_used_this_round = false;
        s.thrust_spent_this_round = 0;
        s.bulkhead_hits_this_round = 0;
        s.ew_level = 0;
        s.disabled_weapon_index = null;
        for (const w of s.weapons) {
          w.shots_fired_this_round = 0;
        }
        if (s.disabled || s.template.is_escort_target) {
          s.energy = 0;
          s.energy_drain_next_round = 0;
        } else {
          let pool = s.template.energy_pool;
          const reactor = s.getModule("reactor");
          if (reactor && this.rules.module_damage_table_mode !== "off") {
            if (
              reactor.isDisabled &&
              this.rules.reactor_zero_rule === "minus_4_energy"
            ) {
              pool = Math.max(0, pool - 4);
            } else if (
              this.rules.module_damage_table_mode === "two_stage_table" &&
              reactor.isDamaged
            ) {
              pool = Math.max(0, pool - 2);
            }
          }
          if (s.energy_drain_next_round > 0) {
            pool = Math.max(0, pool - s.energy_drain_next_round);
            s.energy_drain_next_round = 0;
          }
          s.energy = pool;
        }
      }

      this.log(state, { type: "round_start", initiative_player: starter });

      // --- PHASE 1: MOVEMENT ---
      let turnP = starter;
      while (!state.finished) {
        const p0Rem = state.ships.filter(
          (s) =>
            s.owner_id === 0 &&
            !s.destroyed &&
            !s.moved_this_round &&
            !s.template.is_escort_target,
        );
        const p1Rem = state.ships.filter(
          (s) =>
            s.owner_id === 1 &&
            !s.destroyed &&
            !s.moved_this_round &&
            !s.template.is_escort_target,
        );
        if (p0Rem.length === 0 && p1Rem.length === 0) break;
        const curRem = turnP === 0 ? p0Rem : p1Rem;
        if (curRem.length === 0) {
          turnP = 1 - turnP;
          continue;
        }

        const obs = this.buildObservation(state, turnP, "movement");
        const chosenShipView = bots[turnP].chooseShipToMove(
          obs,
          curRem.map((s) => this.shipToView(s)),
        );
        const actualShip =
          curRem.find((s) => s.id === chosenShipView.id) ?? curRem[0];
        const legalMoves = this.getLegalMoves(actualShip, state);
        let chosenMove = bots[turnP].chooseMovement(
          obs,
          this.shipToView(actualShip),
          legalMoves,
        );
        if (!legalMoves.includes(chosenMove)) {
          chosenMove = legalMoves[0];
        }

        const oldPos = actualShip.pos;
        const oldVel = actualShip.velocity;
        const oldFacing = actualShip.facing;
        let impactSpeed =
          chosenMove.impact_speed ||
          hexDistance(
            [0, 0],
            hexAdd(chosenMove.final_pos, [-oldPos[0], -oldPos[1]]),
          );
        if (chosenMove.hits_border || chosenMove.hits_asteroid) {
          impactSpeed = Math.max(
            1,
            chosenMove.impact_speed,
            hexDistance([0, 0], oldVel),
            hexDistance(oldPos, chosenMove.final_pos),
          );
        }

        actualShip.velocity = chosenMove.new_velocity;
        actualShip.facing = chosenMove.new_facing;
        actualShip.pos = chosenMove.final_pos;
        actualShip.energy -= chosenMove.total_energy_cost;
        actualShip.afterburner_used_this_round = chosenMove.afterburner_paid;
        actualShip.thrust_spent_this_round = chosenMove.thrust_spent;
        actualShip.moved_this_round = true;

        for (const sq of state.squadrons) {
          if (
            sq.carrier_id === actualShip.id &&
            (sq.state === "in_carrier" || sq.state === "repairing")
          ) {
            sq.pos = actualShip.pos;
          }
        }

        this.log(state, {
          type: "move",
          ship_id: actualShip.id,
          ship_name: actualShip.name,
          owner_id: turnP,
          from_pos: [...oldPos],
          to_pos: [...actualShip.pos],
          old_velocity: [...oldVel],
          new_velocity: [...actualShip.velocity],
          old_facing: oldFacing,
          new_facing: actualShip.facing,
          thrust_spent: chosenMove.thrust_spent,
          afterburner: chosenMove.afterburner_paid,
          energy_cost: chosenMove.total_energy_cost,
        });

        if (chosenMove.hits_asteroid) {
          const rawAstDmg = 2 * impactSpeed;
          actualShip.stats.asteroid_collisions += 1;
          const randZone = this.rng.choice(["Н", "ПБ", "ЛБ", "К"] as const);
          const zoneSectorMap: Record<string, string> = {
            "Н": "Н",
            "ПБ": "НП",
            "ЛБ": "НЛ",
            "К": "К",
          };
          const [zone, absorbed, modDmg, modList, hullDmg] =
            this.applyNormalDamageToShip(
              actualShip,
              zoneSectorMap[randZone],
              rawAstDmg,
            );
          if (chosenMove.asteroid_pos !== null) {
            state.asteroids.delete(hexKey(chosenMove.asteroid_pos));
          }
          this.log(state, {
            type: "asteroid_collision",
            ship_id: actualShip.id,
            ship_name: actualShip.name,
            pos: [...actualShip.pos],
            speed: impactSpeed,
            raw_damage: rawAstDmg,
            armor_zone: zone,
            armor_absorbed: absorbed,
            module_damage: modDmg,
            damaged_modules: modList,
            hull_damage: hullDmg,
            target_destroyed: actualShip.destroyed,
          });
          this.checkVictory(state);
        }

        if (
          chosenMove.hits_border &&
          this.rules.boundary_and_stacking_mode === "border_damage_4x_speed"
        ) {
          const rawColDmg = 4 * impactSpeed;
          actualShip.stats.border_collisions += 1;
          const [zone, absorbed, modDmg, modList, hullDmg] =
            this.applyNormalDamageToShip(actualShip, "Н", rawColDmg);
          this.log(state, {
            type: "border_collision",
            ship_id: actualShip.id,
            ship_name: actualShip.name,
            speed: impactSpeed,
            raw_damage: rawColDmg,
            armor_zone: zone,
            armor_absorbed: absorbed,
            module_damage: modDmg,
            damaged_modules: modList,
            hull_damage: hullDmg,
            target_destroyed: actualShip.destroyed,
          });
          this.checkVictory(state);
        }

        if (
          !state.finished &&
          actualShip.template.has_hangar &&
          actualShip.isOperational
        ) {
          this.moveDeployedSquadrons(state, actualShip, bots[turnP]);
        }

        turnP = 1 - turnP;
      }

      if (!state.finished && isEscort) {
        this.moveEscortTarget(state, bots[0]);
      }

      if (state.finished) break;

      // --- PHASE 1.5: EW ALLOCATION & FIGHTERS ---
      for (const pIdx of [starter, 1 - starter]) {
        const pShips = state.ships.filter(
          (s) =>
            s.owner_id === pIdx &&
            s.isOperational &&
            !s.template.is_escort_target,
        );
        if (pShips.length === 0) continue;
        const obs = this.buildObservation(state, pIdx, "phase_1_5");
        for (const s of pShips) {
          if (s.template.has_hangar) {
            this.phase15CarrierFighters(state, s);
          }

          const maxLvl = this.maxAffordableEw(s);
          if (maxLvl > 0) {
            let desired = bots[pIdx].chooseEwLevel(
              obs,
              this.shipToView(s),
              maxLvl,
            );
            desired = Math.max(0, Math.min(maxLvl, Math.trunc(desired)));
            const cost = this.ewCostForLevel(s, desired);
            if (cost <= s.energy) {
              s.ew_level = desired;
              s.energy -= cost;
              if (desired > 0) {
                this.log(state, {
                  type: "ew",
                  ship_id: s.id,
                  ship_name: s.name,
                  owner_id: pIdx,
                  ew_level: desired,
                  energy_cost: cost,
                });
              }
            }
          }
        }
      }

      if (isEscort) {
        const escortTarget = state.ships.find(
          (s) => s.id === state.escort_target_id && !s.destroyed,
        );
        if (escortTarget) {
          escortTarget.ew_level = this.computeEscortTargetEw(state, escortTarget);
          if (escortTarget.ew_level > 0) {
            this.log(state, {
              type: "ew",
              ship_id: escortTarget.id,
              ship_name: escortTarget.name,
              owner_id: escortTarget.owner_id,
              ew_level: escortTarget.ew_level,
              energy_cost: 0,
            });
          }
        }
      }

      // --- PHASE 3: COMBAT ---
      turnP = starter;
      while (!state.finished) {
        const p0Rem = state.ships.filter(
          (s) =>
            s.owner_id === 0 &&
            s.isOperational &&
            !s.activated_this_round &&
            !s.template.is_escort_target,
        );
        const p1Rem = state.ships.filter(
          (s) =>
            s.owner_id === 1 &&
            s.isOperational &&
            !s.activated_this_round &&
            !s.template.is_escort_target,
        );
        if (p0Rem.length === 0 && p1Rem.length === 0) break;
        const curRem = turnP === 0 ? p0Rem : p1Rem;
        if (curRem.length === 0) {
          turnP = 1 - turnP;
          continue;
        }

        const obs = this.buildObservation(state, turnP, "combat");
        const chosenView = bots[turnP].chooseShipToActivate(
          obs,
          curRem.map((s) => this.shipToView(s)),
        );
        const ship = curRem.find((s) => s.id === chosenView.id) ?? curRem[0];
        ship.activated_this_round = true;

        for (let shotLoop = 0; shotLoop < 8; shotLoop++) {
          if (state.finished || !ship.isOperational) break;
          const validShots = this.getValidShots(state, ship);
          if (validShots.length === 0) break;
          const obsShot = this.buildObservation(state, turnP, "combat");
          const shot = bots[turnP].chooseShot(
            obsShot,
            this.shipToView(ship),
            validShots,
          );
          if (shot === null || !validShots.includes(shot)) break;
          this.resolveShot(state, ship, shot);
          this.checkVictory(state);
        }

        if (!state.finished && ship.template.has_hangar) {
          for (const sq of state.squadrons) {
            if (
              sq.carrier_id === ship.id &&
              sq.state === "deployed" &&
              !sq.attacked_this_round &&
              sq.aliveCount > 0
            ) {
              const targets = state.ships.filter(
                (e) =>
                  e.owner_id !== turnP &&
                  !e.destroyed &&
                  hexDistance(sq.pos, e.pos) <= 1,
              );
              if (targets.length > 0) {
                targets.sort(
                  (a, b) =>
                    a.hull +
                    Object.values(a.armor).reduce((x, y) => x + y, 0) -
                    (b.hull + Object.values(b.armor).reduce((x, y) => x + y, 0)),
                );
                this.resolveFighterAttack(state, sq, targets[0]);
                this.checkVictory(state);
              }
            }
          }
        }

        turnP = 1 - turnP;
      }

      if (!state.finished && state.capture_zones.length > 0) {
        this.resolveCaptureZones(state);
      }
    }

    if (!state.finished) {
      state.finished = true;
      if (
        state.capture_zones.length > 0 &&
        state.capture_scores[0] !== state.capture_scores[1]
      ) {
        state.finish_reason = "max_rounds_vp";
        state.winner = state.capture_scores[0] > state.capture_scores[1] ? 0 : 1;
      } else {
        state.finish_reason = "max_rounds_reached";
        const p0Hp = state.ships
          .filter((s) => s.owner_id === 0 && !s.destroyed && !s.disabled)
          .reduce(
            (acc, s) =>
              acc + s.hull + Object.values(s.armor).reduce((x, y) => x + y, 0),
            0,
          );
        const p1Hp = state.ships
          .filter((s) => s.owner_id === 1 && !s.destroyed && !s.disabled)
          .reduce(
            (acc, s) =>
              acc + s.hull + Object.values(s.armor).reduce((x, y) => x + y, 0),
            0,
          );
        if (p0Hp > p1Hp) state.winner = 0;
        else if (p1Hp > p0Hp) state.winner = 1;
        else state.winner = null;
      }
    }

    this.log(state, {
      type: "match_end",
      winner: state.winner,
      reason: state.finish_reason,
      rounds: state.round_num,
      capture_scores: [...state.capture_scores],
    });
    return state;
  }

  resolveCaptureZones(state: GameState): void {
    const gained: [number, number] = [0, 0];
    const zoneDetails: Array<Record<string, unknown>> = [];

    state.capture_zones.forEach((zc, idx) => {
      const p0In = state.ships.some(
        (s) =>
          !s.destroyed &&
          !s.disabled &&
          s.owner_id === 0 &&
          hexDistance(s.pos, zc) <= 1,
      );
      const p1In = state.ships.some(
        (s) =>
          !s.destroyed &&
          !s.disabled &&
          s.owner_id === 1 &&
          hexDistance(s.pos, zc) <= 1,
      );
      let z0: number;
      let z1: number;
      if (this.rules.capture_scoring_mode === "exclusive_uncontested") {
        z0 = p0In && !p1In ? 1 : 0;
        z1 = p1In && !p0In ? 1 : 0;
      } else {
        z0 = p0In ? 1 : 0;
        z1 = p1In ? 1 : 0;
      }
      gained[0] += z0;
      gained[1] += z1;
      zoneDetails.push({ zone_index: idx + 1, center: [...zc], p0: z0, p1: z1 });
    });

    state.capture_scores[0] += gained[0];
    state.capture_scores[1] += gained[1];
    if (gained[0] > 0 || gained[1] > 0) {
      this.log(state, {
        type: "capture_tick",
        gained: [...gained],
        capture_scores: [...state.capture_scores],
        zones: zoneDetails,
      });
    }

    const targetVp = Math.max(1, Math.trunc(this.rules.capture_target_vp));
    if (
      Math.max(state.capture_scores[0], state.capture_scores[1]) >= targetVp &&
      state.capture_scores[0] !== state.capture_scores[1]
    ) {
      state.finished = true;
      state.finish_reason = "capture_points";
      state.winner = state.capture_scores[0] > state.capture_scores[1] ? 0 : 1;
    }
  }

  private moveDeployedSquadrons(
    state: GameState,
    carrier: Ship,
    bot: BaseBot,
  ): void {
    const mySquads = state.squadrons.filter(
      (sq) => sq.carrier_id === carrier.id && sq.state === "deployed",
    );
    const enemies = state.ships.filter(
      (s) => s.owner_id !== carrier.owner_id && !s.destroyed,
    );
    if (enemies.length === 0) return;

    for (const sq of mySquads) {
      if (sq.moved_this_round) continue;
      sq.moved_this_round = true;
      const reachable = generateHexDisk(sq.pos, 2).filter((h) =>
        isInBounds(h, this.rules.map_radius),
      );
      if (sq.aliveCount === 1) {
        const nearCarrier = reachable.filter(
          (h) => hexDistance(h, carrier.pos) <= 1,
        );
        if (nearCarrier.length > 0) {
          const oldP = sq.pos;
          sq.pos = nearCarrier[0];
          if (!hexEq(sq.pos, oldP)) {
            this.log(state, {
              type: "fighter_move",
              squadron_id: sq.id,
              owner_id: sq.owner_id,
              from_pos: [...oldP],
              to_pos: [...sq.pos],
            });
          }
          continue;
        }
      }

      const obs = this.buildObservation(state, carrier.owner_id, "fighter_movement");
      let chosenPos = bot.chooseFighterMove(
        obs,
        this.shipToView(carrier),
        sq,
        reachable,
      );
      if (!reachable.some((h) => hexEq(h, chosenPos))) {
        let nearest = enemies[0];
        let minD = hexDistance(sq.pos, nearest.pos);
        for (let i = 1; i < enemies.length; i++) {
          const d = hexDistance(sq.pos, enemies[i].pos);
          if (d < minD) {
            minD = d;
            nearest = enemies[i];
          }
        }
        chosenPos = reachable[0];
        let minHD = hexDistance(chosenPos, nearest.pos);
        for (let i = 1; i < reachable.length; i++) {
          const d = hexDistance(reachable[i], nearest.pos);
          if (d < minHD) {
            minHD = d;
            chosenPos = reachable[i];
          }
        }
      }
      const oldP = sq.pos;
      sq.pos = chosenPos;
      if (!hexEq(sq.pos, oldP)) {
        this.log(state, {
          type: "fighter_move",
          squadron_id: sq.id,
          owner_id: sq.owner_id,
          from_pos: [...oldP],
          to_pos: [...sq.pos],
        });
      }
    }
  }

  phase15CarrierFighters(state: GameState, carrier: Ship): void {
    const mySquads = state.squadrons.filter(
      (sq) => sq.carrier_id === carrier.id && sq.state !== "destroyed",
    );
    const hasFastDeck =
      this.rules.faction_traits_mode === "enabled" &&
      (carrier.template.faction_traits ?? []).includes("fast_deck");
    const repairTurns = hasFastDeck
      ? Math.min(1, this.rules.fighter_repair_turns)
      : this.rules.fighter_repair_turns;
    const maxActive = this.rules.fighter_max_active_squadrons;

    for (const sq of mySquads) {
      if (
        sq.state === "deployed" &&
        sq.aliveCount <= 1 &&
        hexDistance(sq.pos, carrier.pos) <= 1
      ) {
        sq.pos = carrier.pos;
        sq.state = "repairing";
        sq.repair_turns_left = repairTurns;
        this.log(state, {
          type: "fighter_return",
          squadron_id: sq.id,
          pos: [...sq.pos],
        });
      }
    }

    let activeCount = mySquads.filter((sq) => sq.state === "deployed").length;
    for (const sq of mySquads) {
      if (sq.state === "in_carrier" && activeCount < maxActive) {
        if (carrier.energy >= this.rules.fighter_launch_cost) {
          carrier.energy -= this.rules.fighter_launch_cost;
          sq.state = "deployed";
          sq.pos = carrier.pos;
          activeCount++;
          this.log(state, {
            type: "fighter_launch",
            squadron_id: sq.id,
            carrier_id: carrier.id,
            pos: [...sq.pos],
            energy_cost: this.rules.fighter_launch_cost,
          });
        }
      }
    }
  }

  shipToView(s: Ship): ShipView {
    return {
      id: s.id,
      name: s.name,
      ship_class: s.template.ship_class,
      owner_id: s.owner_id,
      pos: s.pos,
      facing: s.facing,
      velocity: s.velocity,
      speed: hexDistance([0, 0], s.velocity),
      energy: s.energy,
      energy_pool: s.template.energy_pool,
      ew_level: s.ew_level,
      max_ew: this.maxAllowedEw(s),
      ew_costs: this.effectiveEwCosts(s),
      armor: { ...s.armor },
      hull: s.hull,
      max_hull: s.template.max_hull,
      modules: s.modules.map((m) => [
        m.spec.id,
        m.hp,
        m.spec.max_hp,
        m.spec.sectors,
      ]),
      weapons: s.weapons.map((w) => [w.spec, w.shots_fired_this_round]),
      disabled_weapon_index: s.disabled_weapon_index,
      destroyed: s.destroyed,
      disabled: s.disabled,
      moved_this_round: s.moved_this_round,
      activated_this_round: s.activated_this_round,
      thrust_spent_this_round: s.thrust_spent_this_round,
      faction_traits: s.template.faction_traits ?? [],
      is_escort_target: s.template.is_escort_target,
    };
  }
}
