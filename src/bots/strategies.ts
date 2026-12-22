import {
  SECTOR_TO_ARMOR_ZONE,
  hasLineOfSight,
  hexAdd,
  hexDistance,
  hexKey,
  relativeSectors,
  segmentHexHitT,
  type HexCoord,
} from "../hex_math.ts";
import type {
  FighterSquadron,
  GameObservation,
  MoveAction,
  ShipView,
  ShotOption,
} from "../models.ts";
import { SeededRandom } from "../rng.ts";
import { BaseBot } from "./base.ts";

function maxBy<T>(items: readonly T[], scoreFn: (item: T) => number): T {
  let best = items[0];
  let bestVal = scoreFn(best);
  for (let i = 1; i < items.length; i++) {
    const val = scoreFn(items[i]);
    if (val > bestVal) {
      bestVal = val;
      best = items[i];
    }
  }
  return best;
}

function minBy<T>(items: readonly T[], scoreFn: (item: T) => number): T {
  let best = items[0];
  let bestVal = scoreFn(best);
  for (let i = 1; i < items.length; i++) {
    const val = scoreFn(items[i]);
    if (val < bestVal) {
      bestVal = val;
      best = items[i];
    }
  }
  return best;
}

export function expectedShotDamage(shot: ShotOption, weaponDamage: number): number {
  const eff = shot.effective_difficulty;
  let fullHits = 0;
  let glancingHits = 0;
  for (let r = 1; r <= 10; r++) {
    if (r === 10) {
      fullHits++;
    } else if (r === 1) {
      continue;
    } else if (r >= eff) {
      fullHits++;
    } else if (r >= eff - 2) {
      glancingHits++;
    }
  }
  return (fullHits * weaponDamage + glancingHits * Math.floor(weaponDamage / 2)) / 10.0;
}

function bestWeaponRange(ship: ShipView): number {
  if (ship.weapons.length === 0) return 3;
  let m = 0;
  for (const [w] of ship.weapons) {
    if (w.range_max > m) m = w.range_max;
  }
  return m;
}

function minWeaponEnergy(ship: ShipView): number {
  if (ship.weapons.length === 0) return 0;
  let m = Infinity;
  for (const [w] of ship.weapons) {
    if (w.energy_cost < m) m = w.energy_cost;
  }
  return m;
}

function countWeaponsInArc(
  ship: ShipView,
  pos: HexCoord,
  facing: number,
  target: ShipView,
  asteroids?: Set<string> | null,
): number {
  if (asteroids && asteroids.size > 0 && !hasLineOfSight(pos, target.pos, asteroids)) {
    return 0;
  }
  const dist = hexDistance(pos, target.pos);
  const secs = relativeSectors(pos, facing, target.pos);
  let cnt = 0;
  for (const [w] of ship.weapons) {
    if (dist <= w.range_max && secs.some((s) => w.firing_sectors.includes(s))) {
      cnt++;
    }
  }
  return cnt;
}

function asteroidBlocksEnemy(
  obs: GameObservation,
  ship: ShipView,
  astPos: HexCoord | null,
): boolean {
  if (!astPos) return false;
  const bestR = bestWeaponRange(ship);
  for (const e of obs.enemyShips()) {
    if (
      (astPos[0] !== e.pos[0] || astPos[1] !== e.pos[1]) &&
      (astPos[0] !== ship.pos[0] || astPos[1] !== ship.pos[1]) &&
      hexDistance(ship.pos, e.pos) <= bestR
    ) {
      if (segmentHexHitT(ship.pos, e.pos, astPos) !== null) {
        return true;
      }
    }
  }
  return false;
}

function captureZoneBonus(
  obs: GameObservation,
  ship: ShipView,
  finalPos: HexCoord,
  weight = 1.0,
): number {
  if (obs.escort_target_id) {
    return escortMovementBonus(obs, ship, finalPos, weight);
  }
  if (!obs.capture_zones || obs.capture_zones.length === 0) {
    return 0.0;
  }
  const allies = obs.myShips().filter((a) => a.id !== ship.id && !a.disabled);
  const enemies = obs.enemyShips().filter((e) => !e.disabled);
  const exclusive = obs.rules.capture_scoring_mode === "exclusive_uncontested";

  let bestScore = -1e9;
  for (const zc of obs.capture_zones) {
    const d = hexDistance(finalPos, zc);
    const allyIn = allies.some((a) => hexDistance(a.pos, zc) <= 1);
    const enemyIn = enemies.some((e) => hexDistance(e.pos, zc) <= 1);

    let zVal: number;
    if (d <= 1) {
      if (exclusive) {
        zVal = !allyIn && !enemyIn ? 28.0 : enemyIn && !allyIn ? 18.0 : 5.0;
      } else {
        zVal = !allyIn ? 26.0 : 6.0;
      }
    } else {
      let urgency = !allyIn ? 1.0 : 0.35;
      if (exclusive && enemyIn && !allyIn) {
        urgency = 0.85;
      }
      zVal = -Math.max(0, d - 1) * 4.5 * urgency;
    }
    if (zVal > bestScore) {
      bestScore = zVal;
    }
  }
  return bestScore * weight;
}

function getEscortTarget(obs: GameObservation): ShipView | null {
  if (!obs.escort_target_id) return null;
  return obs.ships.find((s) => s.id === obs.escort_target_id && !s.destroyed) ?? null;
}

function escortMovementBonus(
  obs: GameObservation,
  ship: ShipView,
  finalPos: HexCoord,
  weight = 1.0,
): number {
  const target = getEscortTarget(obs);
  if (!target) return 0.0;
  const predictedPos: HexCoord = hexAdd(target.pos, [1, 0]);
  if (obs.player_id === 0) {
    // Defender: keep at least one escort hugging the convoy (<= 1 hex) for EW umbrella, boost & living shield
    const otherEscortsNear = obs
      .myShips()
      .some(
        (a) =>
          a.id !== ship.id &&
          !a.is_escort_target &&
          !a.disabled &&
          hexDistance(a.pos, predictedPos) <= 1,
      );
    const dPred = hexDistance(finalPos, predictedPos);
    const dCur = hexDistance(finalPos, target.pos);
    const d = Math.min(dPred, dCur);
    if (d <= 1) {
      return (otherEscortsNear ? 16.0 : 30.0) * Math.max(0.9, weight);
    }
    return -Math.max(0, d - 1) * (otherEscortsNear ? 3.0 : 6.5);
  }
  // Attacker: intercept the convoy along its forward lane
  const dPred = hexDistance(finalPos, predictedPos);
  const bestR = bestWeaponRange(ship);
  if (dPred <= bestR) {
    return 18.0 - Math.max(0, dPred - Math.min(3, bestR)) * 2.5;
  }
  return 18.0 - (dPred - bestR) * 7.5;
}

function escortShotAdjust(
  obs: GameObservation,
  ship: ShipView,
  shot: ShotOption,
  baseScore: number,
): number {
  if (!obs.escort_target_id) return baseScore;
  const target = getEscortTarget(obs);
  if (!target) return baseScore;

  if (obs.player_id === 0) {
    // Defender: clear asteroids blocking the convoy's lane (q > target.q, r === target.r)
    if (shot.target_kind === "asteroid" && shot.target_pos) {
      const [aq, ar] = shot.target_pos;
      if (ar === target.pos[1] && aq > target.pos[0] && aq <= target.pos[0] + 4) {
        return 42.0 - (aq - target.pos[0]) * 3.0;
      }
    }
    return baseScore;
  }

  // Attacker: prioritize destroying or slowing the convoy, especially near the finish
  if (shot.target_kind === "ship" && shot.target_id === target.id) {
    const distToGoal = obs.escort_destination
      ? hexDistance(target.pos, obs.escort_destination)
      : 6;
    const urgency = distToGoal <= 3 ? 28.0 : distToGoal <= 6 ? 16.0 : 10.0;
    const w = ship.weapons[shot.weapon_index][0];
    if (w.kind === "ion") {
      // Ion hits on engine/ew modules are extra valuable on the convoy
      return Math.max(baseScore, 0) + urgency + 10.0;
    }
    return Math.max(baseScore, 0) + urgency;
  }
  return baseScore;
}

export class RandomBot extends BaseBot {
  static override id = "random";
  static override name = "Случайный бот (Базовый)";
  static override description =
    "Равномерно выбирает случайные легальные действия; нужен как контрольная база.";

  private rng: SeededRandom;

  constructor(seed?: number | null) {
    super();
    this.rng = new SeededRandom(seed);
  }

  chooseMovement(
    _obs: GameObservation,
    _ship: ShipView,
    legalMoves: MoveAction[],
  ): MoveAction {
    return this.rng.choice(legalMoves);
  }

  chooseEwLevel(_obs: GameObservation, _ship: ShipView, maxAffordable: number): number {
    return this.rng.randint(0, maxAffordable);
  }

  chooseShot(
    _obs: GameObservation,
    _ship: ShipView,
    validShots: ShotOption[],
  ): ShotOption | null {
    if (validShots.length === 0) return null;
    const nonAst = validShots.filter((s) => s.target_kind !== "asteroid");
    return this.rng.choice(nonAst.length > 0 ? nonAst : validShots);
  }
}

export class AggressiveBrawlerBot extends BaseBot {
  static override id = "aggressive";
  static override name = "Агрессор-сближение";
  static override description =
    "Сближается на максимальной тяге (включая форсаж), экономит энергию на залпы и фокусит ближайшую цель.";

  chooseMovement(
    obs: GameObservation,
    ship: ShipView,
    legalMoves: MoveAction[],
  ): MoveAction {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return legalMoves[0];
    const astSet = new Set(obs.asteroids.map(hexKey));
    const target = minBy(enemies, (e) => hexDistance(ship.pos, e.pos));
    const desiredRange =
      ship.weapons.length > 0
        ? Math.min(...ship.weapons.map(([w]) => w.range_max))
        : 2;
    const reserveEnergy = minWeaponEnergy(ship);

    return maxBy(legalMoves, (m) => {
      const remE = ship.energy - m.total_energy_cost;
      const dist = hexDistance(m.final_pos, target.pos);
      const inArc = countWeaponsInArc(ship, m.final_pos, m.new_facing, target, astSet);
      let s = inArc * 25.0 - Math.abs(dist - Math.max(1, desiredRange - 1)) * 4.0;
      if (m.hits_border) s -= 120.0;
      if (m.hits_asteroid) s -= 250.0;
      if (remE >= reserveEnergy) s += 18.0;
      s += captureZoneBonus(obs, ship, m.final_pos, 0.9);
      s += remE * 1.2;
      return s;
    });
  }

  chooseEwLevel(obs: GameObservation, ship: ShipView, maxAffordable: number): number {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return 0;
    const minD = Math.min(...enemies.map((e) => hexDistance(ship.pos, e.pos)));
    if (minD <= 6 && maxAffordable >= 1 && ship.energy >= 4) {
      return 1;
    }
    return 0;
  }

  chooseShot(
    obs: GameObservation,
    ship: ShipView,
    validShots: ShotOption[],
  ): ShotOption | null {
    if (validShots.length === 0) return null;
    const enemies = new Map(obs.enemyShips().map((e) => [e.id, e]));

    const score = (shot: ShotOption): number => {
      if (shot.target_kind === "asteroid") {
        return asteroidBlocksEnemy(obs, ship, shot.target_pos) ? 0.6 : -5.0;
      }
      const w = ship.weapons[shot.weapon_index][0];
      const ev = expectedShotDamage(shot, w.damage);
      if (shot.target_kind === "squadron") {
        return ev * 1.4;
      }
      const tgt = enemies.get(shot.target_id)!;
      const zone = SECTOR_TO_ARMOR_ZONE[shot.chosen_target_sector];
      const armorLeft = tgt.armor[zone] ?? 0;
      const finishBonus = tgt.hull <= w.damage && armorLeft === 0 ? 6.0 : 0.0;
      const weakZoneBonus = Math.max(0, 5 - armorLeft) * 0.6;
      return ev + finishBonus + weakZoneBonus;
    };

    const best = maxBy(validShots, score);
    return score(best) <= 0 ? null : best;
  }
}

export class KitingSniperBot extends BaseBot {
  static override id = "kiter";
  static override name = "Кайтер-снайпер";
  static override description =
    "Держит оптимальную дальность, разгоняется до скорости ≥3 (+1 к уклонению) и максимально качает РЭБ.";

  chooseMovement(
    obs: GameObservation,
    ship: ShipView,
    legalMoves: MoveAction[],
  ): MoveAction {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return legalMoves[0];
    const astSet = new Set(obs.asteroids.map(hexKey));
    const nearest = minBy(enemies, (e) => hexDistance(ship.pos, e.pos));
    const optRange = bestWeaponRange(ship);

    return maxBy(legalMoves, (m) => {
      const dist = hexDistance(m.final_pos, nearest.pos);
      const spd = hexDistance([0, 0], m.new_velocity);
      const remE = ship.energy - m.total_energy_cost;
      const inArc = countWeaponsInArc(ship, m.final_pos, m.new_facing, nearest, astSet);

      const spdBonus = spd >= 3 ? 14.0 : 0.0;
      const enemyHitSec = relativeSectors(m.final_pos, m.new_facing, nearest.pos)[0];
      const noseBonus =
        enemyHitSec === "Н"
          ? 5.0
          : enemyHitSec === "НП" || enemyHitSec === "НЛ"
            ? 2.0
            : -4.0;
      const rangeScore =
        dist <= optRange
          ? -Math.abs(dist - optRange) * 3.5
          : -(dist - optRange) * 14.0;
      const borderPen = m.hits_border ? -120.0 : 0.0;
      const astPen = m.hits_asteroid ? -250.0 : 0.0;
      const zoneScore = captureZoneBonus(obs, ship, m.final_pos, 0.85);
      return (
        inArc * 20.0 +
        spdBonus +
        noseBonus +
        rangeScore +
        zoneScore +
        remE * 2.2 +
        borderPen +
        astPen
      );
    });
  }

  chooseEwLevel(obs: GameObservation, ship: ShipView, maxAffordable: number): number {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return 0;
    const closest = Math.min(...enemies.map((e) => hexDistance(ship.pos, e.pos)));
    if (closest > 7) return 0;

    const bestR = bestWeaponRange(ship);
    const inRange = enemies.some((e) => hexDistance(ship.pos, e.pos) <= bestR);
    const reserve = inRange ? minWeaponEnergy(ship) : 0;
    let spent = 0;
    let lvl = 0;
    for (const c of ship.ew_costs.slice(0, maxAffordable)) {
      if (ship.energy - (spent + c) >= reserve) {
        spent += c;
        lvl++;
      } else {
        break;
      }
    }
    return lvl;
  }

  chooseShot(
    obs: GameObservation,
    ship: ShipView,
    validShots: ShotOption[],
  ): ShotOption | null {
    if (validShots.length === 0) return null;
    const enemies = new Map(obs.enemyShips().map((e) => [e.id, e]));

    const score = (shot: ShotOption): number => {
      if (shot.target_kind === "asteroid") {
        return asteroidBlocksEnemy(obs, ship, shot.target_pos) ? 0.6 : -5.0;
      }
      const w = ship.weapons[shot.weapon_index][0];
      const ev = expectedShotDamage(shot, w.damage);
      if (shot.target_kind === "squadron") return ev * 1.2;
      const tgt = enemies.get(shot.target_id)!;
      const zone = SECTOR_TO_ARMOR_ZONE[shot.chosen_target_sector];
      return ev - (tgt.armor[zone] ?? 0) * 0.25;
    };

    const best = maxBy(validShots, score);
    return score(best) <= 0 ? null : best;
  }
}

export class IonHunterBot extends BaseBot {
  static override id = "ion_hunter";
  static override name = "Ионный охотник";
  static override description =
    "Флангует и целится ионными орудиями в кормовые/бортовые секторы, чтобы выбить реактор и двигатель.";

  chooseMovement(
    obs: GameObservation,
    ship: ShipView,
    legalMoves: MoveAction[],
  ): MoveAction {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return legalMoves[0];
    const astSet = new Set(obs.asteroids.map(hexKey));
    const opEnemies = enemies.filter((e) => !e.disabled);
    const pool = opEnemies.length > 0 ? opEnemies : enemies;
    const target = maxBy(
      pool,
      (e) => e.hull + Object.values(e.armor).reduce((a, b) => a + b, 0),
    );
    const ionRanges = ship.weapons
      .filter(([w]) => w.kind === "ion")
      .map(([w]) => w.range_max);
    const prefRange =
      ionRanges.length > 0 ? Math.max(...ionRanges) : bestWeaponRange(ship);

    return maxBy(legalMoves, (m) => {
      const dist = hexDistance(m.final_pos, target.pos);
      const remE = ship.energy - m.total_energy_cost;
      const inArc = countWeaponsInArc(ship, m.final_pos, m.new_facing, target, astSet);
      const hitSecs = relativeSectors(target.pos, target.facing, m.final_pos);
      const flankBonus = hitSecs.some((s) => s === "К" || s === "КП" || s === "КЛ")
        ? 9.0
        : 0.0;
      const rangePen = -Math.abs(dist - Math.max(2, prefRange - 1)) * 3.5;
      const borderPen = m.hits_border ? -120.0 : 0.0;
      const astPen = m.hits_asteroid ? -250.0 : 0.0;
      const zoneScore = captureZoneBonus(obs, ship, m.final_pos, 0.8);
      return (
        inArc * 22.0 +
        flankBonus +
        rangePen +
        zoneScore +
        remE * 1.6 +
        borderPen +
        astPen
      );
    });
  }

  chooseEwLevel(_obs: GameObservation, ship: ShipView, maxAffordable: number): number {
    return ship.energy >= 4 ? Math.min(maxAffordable, 2) : 0;
  }

  chooseShot(
    obs: GameObservation,
    ship: ShipView,
    validShots: ShotOption[],
  ): ShotOption | null {
    if (validShots.length === 0) return null;
    const enemies = new Map(obs.enemyShips().map((e) => [e.id, e]));

    const score = (shot: ShotOption): number => {
      if (shot.target_kind === "asteroid") {
        return asteroidBlocksEnemy(obs, ship, shot.target_pos) ? 0.6 : -5.0;
      }
      const w = ship.weapons[shot.weapon_index][0];
      const ev = expectedShotDamage(shot, w.damage);
      if (shot.target_kind === "squadron") return ev * 1.1;
      const tgt = enemies.get(shot.target_id)!;
      if (w.kind === "ion") {
        if (tgt.disabled) return -10.0;
        const aftBonus =
          shot.chosen_target_sector === "К" ||
          shot.chosen_target_sector === "КП" ||
          shot.chosen_target_sector === "КЛ"
            ? 6.0
            : 1.5;
        return ev * 1.6 + aftBonus;
      }
      const zone = SECTOR_TO_ARMOR_ZONE[shot.chosen_target_sector];
      const armorLeft = tgt.armor[zone] ?? 0;
      return ev + (armorLeft === 0 ? 3.0 : 0.0) + (tgt.disabled ? 2.0 : 0.0);
    };

    const best = maxBy(validShots, score);
    return score(best) <= 0 ? null : best;
  }
}

export class LookaheadTacticalBot extends BaseBot {
  static override id = "lookahead";
  static override name = "Тактик (оценка угрозы и фокуса)";
  static override description =
    "Комбинированный бот: оценивает ожидаемый урон, фокус-огонь, уязвимую броню, РЭБ и опасность от врагов.";

  override chooseShipToMove(_obs: GameObservation, unmovedShips: ShipView[]): ShipView {
    return minBy(
      unmovedShips,
      (s) => s.speed + (s.ship_class === "Эсминец" ? 1 : 0),
    );
  }

  override chooseShipToActivate(_obs: GameObservation, readyShips: ShipView[]): ShipView {
    return maxBy(
      readyShips,
      (s) => s.weapons.reduce((acc, [w]) => acc + w.damage, 0) + s.energy,
    );
  }

  chooseMovement(
    obs: GameObservation,
    ship: ShipView,
    legalMoves: MoveAction[],
  ): MoveAction {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return legalMoves[0];
    const astSet = new Set(obs.asteroids.map(hexKey));
    const opEnemies = enemies.filter((e) => !e.disabled);
    const pool = opEnemies.length > 0 ? opEnemies : enemies;
    const focus = minBy(
      pool,
      (e) =>
        e.hull * 1.6 +
        Math.min(...Object.values(e.armor)) -
        (e.activated_this_round ? 2.0 : 0.0),
    );
    const bestR = bestWeaponRange(ship);

    return maxBy(legalMoves, (m) => {
      const remE = ship.energy - m.total_energy_cost;
      const spd = hexDistance([0, 0], m.new_velocity);
      const dist = hexDistance(m.final_pos, focus.pos);
      const inArc = countWeaponsInArc(ship, m.final_pos, m.new_facing, focus, astSet);

      const nearest = minBy(enemies, (e) => hexDistance(m.final_pos, e.pos));
      const hitSecs = relativeSectors(m.final_pos, m.new_facing, nearest.pos);
      const exposedArmor = Math.min(
        ...hitSecs.map((sec) => ship.armor[SECTOR_TO_ARMOR_ZONE[sec]] ?? 0),
      );

      const weaponReserve = minWeaponEnergy(ship);
      const fireReady = remE >= weaponReserve ? 16.0 : -12.0;
      const rangeScore =
        dist <= bestR
          ? -Math.abs(dist - Math.max(2, bestR - 1)) * 3.0
          : -(dist - bestR) * 12.0;
      const evasion = spd >= 3 ? 9.0 : 0.0;
      const borderPen = m.hits_border ? -140.0 : 0.0;
      const astPen = m.hits_asteroid ? -260.0 : 0.0;
      const zoneScore = captureZoneBonus(obs, ship, m.final_pos, 1.1);

      return (
        inArc * 24.0 +
        fireReady +
        evasion +
        exposedArmor * 1.8 +
        rangeScore +
        zoneScore +
        remE * 2.0 +
        borderPen +
        astPen
      );
    });
  }

  chooseEwLevel(obs: GameObservation, ship: ShipView, maxAffordable: number): number {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return 0;
    const threats = enemies.filter(
      (e) => !e.disabled && hexDistance(ship.pos, e.pos) <= 6,
    ).length;
    if (threats === 0) return 0;

    const bestR = bestWeaponRange(ship);
    const inRange = enemies.some((e) => hexDistance(ship.pos, e.pos) <= bestR);
    const reserve =
      inRange && ship.weapons.length > 0
        ? Math.max(...ship.weapons.map(([w]) => w.energy_cost))
        : 0;
    const maxDesired = threats >= 2 ? maxAffordable : Math.min(maxAffordable, 2);
    let spent = 0;
    let lvl = 0;
    for (const c of ship.ew_costs.slice(0, maxDesired)) {
      if (ship.energy - (spent + c) >= reserve) {
        spent += c;
        lvl++;
      } else {
        break;
      }
    }
    return lvl;
  }

  chooseShot(
    obs: GameObservation,
    ship: ShipView,
    validShots: ShotOption[],
  ): ShotOption | null {
    if (validShots.length === 0) return null;
    const enemies = new Map(obs.enemyShips().map((e) => [e.id, e]));
    const modWeights: Record<string, number> = {
      reactor: 2.4,
      weapons: 2.0,
      engine: 1.7,
      ew: 1.3,
      sensors: 1.1,
    };

    const score = (shot: ShotOption): number => {
      if (shot.target_kind === "asteroid") {
        return asteroidBlocksEnemy(obs, ship, shot.target_pos) ? 0.6 : -5.0;
      }
      const w = ship.weapons[shot.weapon_index][0];
      const ev = expectedShotDamage(shot, w.damage);
      if (shot.target_kind === "squadron") return ev * 1.35;
      const tgt = enemies.get(shot.target_id)!;
      if (w.kind === "ion") {
        if (tgt.disabled) return -10.0;
        const intactInSec = tgt.modules.filter(
          (m) => m[1] > 0 && m[3].includes(shot.chosen_target_sector),
        );
        if (intactInSec.length === 0) return -5.0;
        const firstModId = intactInSec[0][0];
        return ev * (modWeights[firstModId] ?? 1.0);
      }
      const zone = SECTOR_TO_ARMOR_ZONE[shot.chosen_target_sector];
      const armorLeft = tgt.armor[zone] ?? 0;
      const killBonus = armorLeft + tgt.hull <= w.damage ? 10.0 : 0.0;
      const penetrationBonus =
        armorLeft === 0 ? 3.5 : Math.max(0, 3 - armorLeft) * 0.5;
      return ev + killBonus + penetrationBonus;
    };

    const best = maxBy(validShots, score);
    return score(best) <= 0 ? null : best;
  }
}

export class TurretDriftBot extends BaseBot {
  static override id = "turret_drift";
  static override name = "Турельный дрейф (скорость 1)";
  static override description =
    "Разгоняется до скорости 1 в сторону врага и больше не меняет вектор без нужды " +
    "(край поля, астероид или выход из дальности), вращается на месте и тратит энергию на РЭБ и орудия.";

  chooseMovement(
    obs: GameObservation,
    ship: ShipView,
    legalMoves: MoveAction[],
  ): MoveAction {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return legalMoves[0];
    const astSet = new Set(obs.asteroids.map(hexKey));
    const opEnemies = enemies.filter((e) => !e.disabled);
    const pool = opEnemies.length > 0 ? opEnemies : enemies;
    const focus = minBy(pool, (e) => hexDistance(ship.pos, e.pos));
    const bestR = bestWeaponRange(ship);

    let primaryIdx = -1;
    if (ship.weapons.length > 0) {
      primaryIdx = 0;
      let maxDmg = ship.weapons[0][0].damage;
      for (let i = 1; i < ship.weapons.length; i++) {
        if (ship.weapons[i][0].damage > maxDmg) {
          maxDmg = ship.weapons[i][0].damage;
          primaryIdx = i;
        }
      }
    }

    const keepMoves = legalMoves.filter(
      (m) =>
        m.new_velocity[0] === ship.velocity[0] &&
        m.new_velocity[1] === ship.velocity[1] &&
        !m.hits_border &&
        !m.hits_asteroid,
    );
    const safeKeepMoves = keepMoves.filter((m) => {
      const nxt = hexAdd(m.final_pos, ship.velocity);
      return hexDistance([0, 0], nxt) <= obs.map_radius && !astSet.has(hexKey(nxt));
    });
    const candidateKeep = safeKeepMoves.length > 0 ? safeKeepMoves : keepMoves;

    let mustChangeVector = true;
    if (ship.speed === 1 && candidateKeep.length > 0) {
      const driftPos = candidateKeep[0].final_pos;
      const curDist = hexDistance(ship.pos, focus.pos);
      const driftDist = hexDistance(driftPos, focus.pos);
      const nxtStep = hexAdd(driftPos, ship.velocity);
      const willCrashNext =
        hexDistance([0, 0], nxtStep) > obs.map_radius || astSet.has(hexKey(nxtStep));
      const driftingAwayOutOfRange = driftDist > bestR && driftDist >= curDist;
      if (!willCrashNext && !driftingAwayOutOfRange) {
        mustChangeVector = false;
      }
    }

    return maxBy(legalMoves, (m) => {
      const spd = hexDistance([0, 0], m.new_velocity);
      const remE = ship.energy - m.total_energy_cost;
      const dist = hexDistance(m.final_pos, focus.pos);

      let velScore: number;
      if (!mustChangeVector) {
        if (
          m.new_velocity[0] === ship.velocity[0] &&
          m.new_velocity[1] === ship.velocity[1] &&
          !m.hits_border &&
          !m.hits_asteroid
        ) {
          velScore = 1000.0;
        } else {
          velScore = -500.0;
        }
      } else {
        if (m.hits_border || m.hits_asteroid) {
          velScore = -1000.0;
        } else if (spd === 1) {
          velScore = 300.0 - dist * 7.0;
          const nxtPos = hexAdd(m.final_pos, m.new_velocity);
          if (
            hexDistance([0, 0], nxtPos) > obs.map_radius ||
            astSet.has(hexKey(nxtPos))
          ) {
            velScore -= 120.0;
          }
        } else if (spd === 0) {
          velScore = 120.0 - dist * 5.0;
        } else {
          velScore = -120.0 * spd - dist * 4.0;
        }
      }

      const inArcFocus = countWeaponsInArc(
        ship,
        m.final_pos,
        m.new_facing,
        focus,
        astSet,
      );
      let inArcAny = 0;
      for (const e of enemies) {
        const c = countWeaponsInArc(ship, m.final_pos, m.new_facing, e, astSet);
        if (c > inArcAny) inArcAny = c;
      }

      let primaryInArc = 0;
      if (primaryIdx >= 0 && primaryIdx !== ship.disabled_weapon_index) {
        const pw = ship.weapons[primaryIdx][0];
        if (
          dist <= pw.range_max &&
          hasLineOfSight(m.final_pos, focus.pos, astSet) &&
          relativeSectors(m.final_pos, m.new_facing, focus.pos).some((s) =>
            pw.firing_sectors.includes(s),
          )
        ) {
          primaryInArc = 1;
        }
      }

      const hitSec = relativeSectors(m.final_pos, m.new_facing, focus.pos)[0];
      const noseBonus =
        hitSec === "Н" ? 2.0 : hitSec === "НП" || hitSec === "НЛ" ? 0.8 : 0.0;
      const freeTurnBonus = m.extra_turn_cost === 0 ? 12.0 : 0.0;

      return (
        velScore +
        inArcFocus * 30.0 +
        primaryInArc * 18.0 +
        inArcAny * 8.0 +
        freeTurnBonus +
        remE * 2.5 +
        noseBonus
      );
    });
  }

  chooseEwLevel(obs: GameObservation, ship: ShipView, maxAffordable: number): number {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return 0;
    const astSet = new Set(obs.asteroids.map(hexKey));
    const closest = Math.min(...enemies.map((e) => hexDistance(ship.pos, e.pos)));
    if (closest > 7) return 0;

    const enemySquads = obs
      .enemySquadrons()
      .filter((sq) => sq.state === "deployed" && sq.alive_count > 0);

    let gunReserve = 0;
    for (let wIdx = 0; wIdx < ship.weapons.length; wIdx++) {
      if (wIdx === ship.disabled_weapon_index) continue;
      const [w] = ship.weapons[wIdx];
      const hasShipTarget = enemies.some(
        (e) =>
          hexDistance(ship.pos, e.pos) <= w.range_max &&
          hasLineOfSight(ship.pos, e.pos, astSet) &&
          relativeSectors(ship.pos, ship.facing, e.pos).some((s) =>
            w.firing_sectors.includes(s),
          ),
      );
      const hasSqTarget =
        w.kind === "normal" &&
        enemySquads.some(
          (sq) =>
            hexDistance(ship.pos, sq.pos) <= w.range_max &&
            hasLineOfSight(ship.pos, sq.pos, astSet) &&
            relativeSectors(ship.pos, ship.facing, sq.pos).some((s) =>
              w.firing_sectors.includes(s),
            ),
        );
      if (hasShipTarget || hasSqTarget) {
        gunReserve += w.energy_cost * w.max_shots_per_round;
      }
    }

    gunReserve = Math.min(ship.energy, gunReserve);
    const ewBudget = Math.max(0, ship.energy - gunReserve);

    let spent = 0;
    let lvl = 0;
    for (const c of ship.ew_costs.slice(0, maxAffordable)) {
      if (spent + c <= ewBudget) {
        spent += c;
        lvl++;
      } else {
        break;
      }
    }
    return lvl;
  }

  chooseShot(
    obs: GameObservation,
    ship: ShipView,
    validShots: ShotOption[],
  ): ShotOption | null {
    if (validShots.length === 0) return null;
    const enemies = new Map(obs.enemyShips().map((e) => [e.id, e]));
    const modWeights: Record<string, number> = {
      reactor: 2.4,
      weapons: 2.0,
      engine: 1.7,
      ew: 1.3,
      sensors: 1.1,
    };

    const score = (shot: ShotOption): number => {
      if (shot.target_kind === "asteroid") {
        return asteroidBlocksEnemy(obs, ship, shot.target_pos) ? 0.6 : -5.0;
      }
      const w = ship.weapons[shot.weapon_index][0];
      const ev = expectedShotDamage(shot, w.damage);
      if (shot.target_kind === "squadron") return ev * 1.35;
      const tgt = enemies.get(shot.target_id)!;
      if (w.kind === "ion") {
        if (tgt.disabled) return -10.0;
        const intactInSec = tgt.modules.filter(
          (m) => m[1] > 0 && m[3].includes(shot.chosen_target_sector),
        );
        if (intactInSec.length === 0) return -5.0;
        const firstModId = intactInSec[0][0];
        return ev * (modWeights[firstModId] ?? 1.0);
      }
      const zone = SECTOR_TO_ARMOR_ZONE[shot.chosen_target_sector];
      const armorLeft = tgt.armor[zone] ?? 0;
      const killBonus = armorLeft + tgt.hull <= w.damage ? 10.0 : 0.0;
      const penetrationBonus =
        armorLeft === 0 ? 3.5 : Math.max(0, 3 - armorLeft) * 0.5;
      return ev + killBonus + penetrationBonus;
    };

    const best = maxBy(validShots, score);
    return score(best) <= 0 ? null : best;
  }
}

export class FormationFocusBot extends BaseBot {
  static override id = "formation_focus";
  static override name = "Плотный строй + фокус цели";
  static override description =
    "Держит корабли флота рядом (в 1–2 гексах друг от друга) и концентрирует огонь " +
    "всех кораблей по одному выбранному противнику до его вывода из строя.";

  private static pickFleetFocus(obs: GameObservation): ShipView | null {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return null;
    const opEnemies = enemies.filter((e) => !e.disabled);
    const pool = opEnemies.length > 0 ? opEnemies : enemies;
    const ownOpAll = obs.myShips().filter((s) => !s.disabled);
    const ownOp = ownOpAll.length > 0 ? ownOpAll : obs.myShips();
    if (ownOp.length === 0) return pool[0];

    let best = pool[0];
    let bestVal = -Infinity;
    for (const e of pool) {
      const avgDist =
        ownOp.reduce((acc, s) => acc + hexDistance(s.pos, e.pos), 0) / ownOp.length;
      const hullMissing = e.max_hull - e.hull;
      const armorTotal = Object.values(e.armor).reduce((a, b) => a + b, 0);
      const val =
        hullMissing * 4.5 - avgDist * 1.8 - armorTotal * 0.25 - e.hull * 0.4;
      if (val > bestVal || (val === bestVal && e.id > best.id)) {
        bestVal = val;
        best = e;
      }
    }
    return best;
  }

  chooseMovement(
    obs: GameObservation,
    ship: ShipView,
    legalMoves: MoveAction[],
  ): MoveAction {
    const focus = FormationFocusBot.pickFleetFocus(obs);
    if (!focus) return legalMoves[0];

    const astSet = new Set(obs.asteroids.map(hexKey));
    const allies = obs.myShips().filter((a) => a.id !== ship.id && !a.destroyed);
    const bestR = bestWeaponRange(ship);
    const desiredRange = Math.min(bestR, 3);

    const allyAnchorPositions = allies.map((a) =>
      a.moved_this_round ? hexAdd(a.pos, a.velocity) : a.pos,
    );

    return maxBy(legalMoves, (m) => {
      if (m.hits_border || m.hits_asteroid) return -1000.0;
      const distFocus = hexDistance(m.final_pos, focus.pos);
      const remE = ship.energy - m.total_energy_cost;
      const spd = hexDistance([0, 0], m.new_velocity);

      let cohesion = 0.0;
      if (allyAnchorPositions.length > 0) {
        const allyDists = allyAnchorPositions.map((ap) =>
          hexDistance(m.final_pos, ap),
        );
        for (const d of allyDists) {
          if (d >= 1 && d <= 2) {
            cohesion += 20.0;
          } else if (d === 0) {
            cohesion += 8.0;
          } else {
            cohesion -= (d - 2) * 16.0;
          }
        }
        const maxAllyD = Math.max(...allyDists);
        if (maxAllyD > 3) {
          cohesion -= (maxAllyD - 3) * 18.0;
        }
      }

      let rangeScore = -Math.abs(distFocus - desiredRange) * 5.5;
      if (distFocus <= bestR) rangeScore += 14.0;

      const inArcFocus = countWeaponsInArc(
        ship,
        m.final_pos,
        m.new_facing,
        focus,
        astSet,
      );
      const losBonus = hasLineOfSight(m.final_pos, focus.pos, astSet) ? 8.0 : -6.0;

      const nxtPos = hexAdd(m.final_pos, m.new_velocity);
      let driftPenalty = 0.0;
      if (
        hexDistance([0, 0], nxtPos) > obs.map_radius ||
        astSet.has(hexKey(nxtPos))
      ) {
        driftPenalty = -140.0;
      }

      const hitSec = relativeSectors(m.final_pos, m.new_facing, focus.pos)[0];
      const noseBonus =
        hitSec === "Н" ? 2.5 : hitSec === "НП" || hitSec === "НЛ" ? 1.0 : 0.0;
      const speedBonus = spd >= 3 ? 3.0 : spd === 2 ? 1.0 : 0.0;
      const zoneScore = captureZoneBonus(obs, ship, m.final_pos, 0.9);

      return (
        cohesion +
        rangeScore +
        zoneScore +
        inArcFocus * 24.0 +
        losBonus +
        driftPenalty +
        remE * 2.0 +
        noseBonus +
        speedBonus
      );
    });
  }

  chooseEwLevel(obs: GameObservation, ship: ShipView, maxAffordable: number): number {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return 0;
    const threats = enemies.filter(
      (e) => !e.disabled && hexDistance(ship.pos, e.pos) <= 6,
    ).length;
    if (threats === 0) return 0;

    const focus = FormationFocusBot.pickFleetFocus(obs);
    const astSet = new Set(obs.asteroids.map(hexKey));
    let gunReserve = 0;
    const targetList = focus ? [focus] : enemies;
    for (let wIdx = 0; wIdx < ship.weapons.length; wIdx++) {
      if (wIdx === ship.disabled_weapon_index) continue;
      const [w] = ship.weapons[wIdx];
      const canShoot = targetList.some(
        (t) =>
          hexDistance(ship.pos, t.pos) <= w.range_max &&
          hasLineOfSight(ship.pos, t.pos, astSet) &&
          relativeSectors(ship.pos, ship.facing, t.pos).some((s) =>
            w.firing_sectors.includes(s),
          ),
      );
      if (canShoot) gunReserve += w.energy_cost;
    }

    gunReserve = Math.min(ship.energy, gunReserve);
    const ewBudget = Math.max(0, ship.energy - gunReserve);
    const maxDesired = threats >= 2 ? maxAffordable : Math.min(maxAffordable, 2);

    let spent = 0;
    let lvl = 0;
    for (const c of ship.ew_costs.slice(0, maxDesired)) {
      if (spent + c <= ewBudget) {
        spent += c;
        lvl++;
      } else {
        break;
      }
    }
    return lvl;
  }

  override chooseShipToActivate(obs: GameObservation, readyShips: ShipView[]): ShipView {
    const focus = FormationFocusBot.pickFleetFocus(obs);
    if (!focus) return readyShips[0];
    const astSet = new Set(obs.asteroids.map(hexKey));
    let best = readyShips[0];
    let bestKey: [number, number, number] = [
      countWeaponsInArc(best, best.pos, best.facing, focus, astSet),
      best.energy,
      -best.hull,
    ];
    for (let i = 1; i < readyShips.length; i++) {
      const s = readyShips[i];
      const k: [number, number, number] = [
        countWeaponsInArc(s, s.pos, s.facing, focus, astSet),
        s.energy,
        -s.hull,
      ];
      if (
        k[0] > bestKey[0] ||
        (k[0] === bestKey[0] && k[1] > bestKey[1]) ||
        (k[0] === bestKey[0] && k[1] === bestKey[1] && k[2] > bestKey[2])
      ) {
        best = s;
        bestKey = k;
      }
    }
    return best;
  }

  chooseShot(
    obs: GameObservation,
    ship: ShipView,
    validShots: ShotOption[],
  ): ShotOption | null {
    if (validShots.length === 0) return null;
    const focus = FormationFocusBot.pickFleetFocus(obs);
    const enemies = new Map(obs.enemyShips().map((e) => [e.id, e]));
    const modWeights: Record<string, number> = {
      reactor: 2.4,
      weapons: 2.0,
      engine: 1.7,
      ew: 1.3,
      sensors: 1.1,
    };

    const score = (shot: ShotOption): number => {
      if (shot.target_kind === "asteroid") {
        if (focus && shot.target_pos) {
          if (
            (shot.target_pos[0] !== focus.pos[0] || shot.target_pos[1] !== focus.pos[1]) &&
            (shot.target_pos[0] !== ship.pos[0] || shot.target_pos[1] !== ship.pos[1])
          ) {
            if (segmentHexHitT(ship.pos, focus.pos, shot.target_pos) !== null) {
              return 1.8;
            }
          }
        }
        return asteroidBlocksEnemy(obs, ship, shot.target_pos) ? 0.6 : -5.0;
      }

      const w = ship.weapons[shot.weapon_index][0];
      const ev = expectedShotDamage(shot, w.damage);
      if (shot.target_kind === "squadron") return ev * 1.15;

      const tgt = enemies.get(shot.target_id)!;
      const focusBonus = focus && tgt.id === focus.id ? 100.0 : 0.0;

      if (w.kind === "ion") {
        if (tgt.disabled) return -10.0;
        const intactInSec = tgt.modules.filter(
          (m) => m[1] > 0 && m[3].includes(shot.chosen_target_sector),
        );
        if (intactInSec.length === 0) return -5.0;
        const firstModId = intactInSec[0][0];
        return focusBonus + ev * (modWeights[firstModId] ?? 1.0);
      }

      const zone = SECTOR_TO_ARMOR_ZONE[shot.chosen_target_sector];
      const armorLeft = tgt.armor[zone] ?? 0;
      const killBonus = armorLeft + tgt.hull <= w.damage ? 12.0 : 0.0;
      const penetrationBonus =
        armorLeft === 0 ? 3.5 : Math.max(0, 3 - armorLeft) * 0.5;
      return focusBonus + ev + killBonus + penetrationBonus;
    };

    const best = maxBy(validShots, score);
    return score(best) <= 0 ? null : best;
  }
}

export class SniperFactionBot extends BaseBot {
  static override id = "sniper_f";
  static override name = "Снайпер (Ф)";
  static override description =
    "Фракционный бот дальнего боя: держит дистанцию 5–7 гексов, пользуется Оптической стабилизацией (≤1 ОТ), " +
    "активирует «Маяк» первым для Целеуказания и концентрирует высокоточный огонь по отмеченной цели.";

  private static pickFocusTarget(obs: GameObservation): ShipView | null {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return null;
    if (obs.escort_target_id && obs.player_id === 1) {
      const convoy = enemies.find((e) => e.is_escort_target);
      if (convoy) return convoy;
    }
    const opEnemies = enemies.filter((e) => !e.disabled);
    const pool = opEnemies.length > 0 ? opEnemies : enemies;
    const designated = new Set(obs.designated_targets);

    return maxBy(pool, (e) => {
      const hullMissing = e.max_hull - e.hull;
      const armorTotal = Object.values(e.armor).reduce((a, b) => a + b, 0);
      const desBonus = designated.has(e.id) ? 12.0 : 0.0;
      const threat = e.weapons.reduce((acc, [w]) => acc + w.damage, 0);
      return desBonus + hullMissing * 4.0 + threat * 0.4 - armorTotal * 0.2 - e.hull * 0.5;
    });
  }

  override chooseShipToMove(_obs: GameObservation, unmovedShips: ShipView[]): ShipView {
    // Move agile / support ships first; save heavy low-maneuverability cruisers for last
    return maxBy(unmovedShips, (s) => {
      const hasDes = s.faction_traits.includes("target_designation") ? 2 : 0;
      return s.speed + (s.ship_class === "Крейсер" ? -5 : 1) + hasDes;
    });
  }

  override chooseShipToActivate(obs: GameObservation, readyShips: ShipView[]): ShipView {
    const focus = SniperFactionBot.pickFocusTarget(obs);
    const astSet = new Set(obs.asteroids.map(hexKey));
    const designated = new Set(obs.designated_targets);

    return maxBy(readyShips, (s) => {
      const hasDes = s.faction_traits.includes("target_designation");
      if (hasDes && focus && !designated.has(focus.id)) {
        const canHitFocus = countWeaponsInArc(s, s.pos, s.facing, focus, astSet) > 0;
        if (canHitFocus) return 10000 + s.energy;
      }
      if (hasDes) {
        const anyTarget = obs
          .enemyShips()
          .some((e) => !designated.has(e.id) && countWeaponsInArc(s, s.pos, s.facing, e, astSet) > 0);
        if (anyTarget) return 8000 + s.energy;
      }
      const focusArc = focus ? countWeaponsInArc(s, s.pos, s.facing, focus, astSet) : 0;
      const dmgSum = s.weapons.reduce((acc, [w]) => acc + w.damage, 0);
      return focusArc * 50 + dmgSum + s.energy;
    });
  }

  chooseMovement(
    obs: GameObservation,
    ship: ShipView,
    legalMoves: MoveAction[],
  ): MoveAction {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return legalMoves[0];
    const focus = SniperFactionBot.pickFocusTarget(obs) ?? enemies[0];
    const astSet = new Set(obs.asteroids.map(hexKey));
    const bestR = bestWeaponRange(ship);
    const prefBandLow = Math.min(5, bestR);
    const prefBandHigh = Math.min(7, bestR);
    const hasStab = ship.faction_traits.includes("optical_stabilization");

    return maxBy(legalMoves, (m) => {
      if (m.hits_border || m.hits_asteroid) return -1000.0;

      const remE = ship.energy - m.total_energy_cost;
      const distFocus = hexDistance(m.final_pos, focus.pos);
      const nearestEnemy = minBy(enemies, (e) => hexDistance(m.final_pos, e.pos));
      const distNearest = hexDistance(m.final_pos, nearestEnemy.pos);

      // Desired sniper range band: 5..7 hexes (staying within bestR)
      let rangeScore: number;
      if (distFocus >= prefBandLow && distFocus <= prefBandHigh) {
        rangeScore = 24.0;
      } else if (distFocus > prefBandHigh) {
        rangeScore = 24.0 - (distFocus - prefBandHigh) * 11.0;
      } else {
        rangeScore = 24.0 - (prefBandLow - distFocus) * 6.5;
      }

      // Penalty for letting enemies get inside close-brawl range (< 4 hexes)
      const closeDanger = distNearest < 4 ? -(4 - distNearest) * 9.0 : 0.0;

      // Aim front arc with LoS at focus (or any enemy)
      const inArcFocus = countWeaponsInArc(ship, m.final_pos, m.new_facing, focus, astSet);
      let inArcAny = 0;
      for (const e of enemies) {
        const c = countWeaponsInArc(ship, m.final_pos, m.new_facing, e, astSet);
        if (c > inArcAny) inArcAny = c;
      }

      // Optical stabilization bonus when spending <= 1 thrust and engaging at 5+ hexes
      const stabBonus =
        hasStab && m.thrust_spent <= 1 && distFocus >= 5 ? 11.0 : 0.0;

      // Keep strongest nose armor toward nearest threat
      const hitSecs = relativeSectors(m.final_pos, m.new_facing, nearestEnemy.pos);
      const exposedArmor = Math.min(
        ...hitSecs.map((sec) => ship.armor[SECTOR_TO_ARMOR_ZONE[sec]] ?? 0),
      );
      const noseBonus = hitSecs[0] === "Н" ? 6.0 : hitSecs[0] === "НП" || hitSecs[0] === "НЛ" ? 2.5 : -5.0;

      // Reserve energy for guns
      const reserve = minWeaponEnergy(ship);
      const fireReady = remE >= reserve ? 15.0 : -14.0;

      // 1-step drift safety check
      const nxtPos = hexAdd(m.final_pos, m.new_velocity);
      const driftPen =
        hexDistance([0, 0], nxtPos) > obs.map_radius || astSet.has(hexKey(nxtPos))
          ? -130.0
          : 0.0;

      const zoneScore = captureZoneBonus(obs, ship, m.final_pos, 0.55);

      return (
        inArcFocus * 26.0 +
        inArcAny * 8.0 +
        rangeScore +
        closeDanger +
        stabBonus +
        fireReady +
        exposedArmor * 1.6 +
        noseBonus +
        zoneScore +
        driftPen +
        remE * 2.0
      );
    });
  }

  chooseEwLevel(obs: GameObservation, ship: ShipView, maxAffordable: number): number {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return 0;
    const astSet = new Set(obs.asteroids.map(hexKey));
    const threats = enemies.filter(
      (e) => !e.disabled && hexDistance(ship.pos, e.pos) <= 7,
    ).length;
    if (threats === 0) return 0;

    let gunReserve = 0;
    for (let wIdx = 0; wIdx < ship.weapons.length; wIdx++) {
      if (wIdx === ship.disabled_weapon_index) continue;
      const [w] = ship.weapons[wIdx];
      const hasTarget = enemies.some(
        (e) =>
          hexDistance(ship.pos, e.pos) <= w.range_max &&
          hasLineOfSight(ship.pos, e.pos, astSet) &&
          relativeSectors(ship.pos, ship.facing, e.pos).some((s) =>
            w.firing_sectors.includes(s),
          ),
      );
      if (hasTarget) {
        gunReserve += w.energy_cost;
      }
    }

    gunReserve = Math.min(ship.energy, gunReserve);
    const ewBudget = Math.max(0, ship.energy - gunReserve);
    const maxDesired = threats >= 2 ? maxAffordable : Math.min(maxAffordable, 2);

    let spent = 0;
    let lvl = 0;
    for (const c of ship.ew_costs.slice(0, maxDesired)) {
      if (spent + c <= ewBudget) {
        spent += c;
        lvl++;
      } else {
        break;
      }
    }
    return lvl;
  }

  chooseShot(
    obs: GameObservation,
    ship: ShipView,
    validShots: ShotOption[],
  ): ShotOption | null {
    if (validShots.length === 0) return null;
    const focus = SniperFactionBot.pickFocusTarget(obs);
    const enemies = new Map(obs.enemyShips().map((e) => [e.id, e]));
    const designated = new Set(obs.designated_targets);
    const hasDesignationTrait = ship.faction_traits.includes("target_designation");
    const modWeights: Record<string, number> = {
      reactor: 2.5,
      weapons: 2.2,
      ew: 1.9,
      sensors: 1.8,
      engine: 1.6,
    };

    const score = (shot: ShotOption): number => {
      if (shot.target_kind === "asteroid") {
        if (focus && shot.target_pos) {
          if (
            (shot.target_pos[0] !== focus.pos[0] || shot.target_pos[1] !== focus.pos[1]) &&
            (shot.target_pos[0] !== ship.pos[0] || shot.target_pos[1] !== ship.pos[1])
          ) {
            if (segmentHexHitT(ship.pos, focus.pos, shot.target_pos) !== null) {
              return 2.0;
            }
          }
        }
        return asteroidBlocksEnemy(obs, ship, shot.target_pos) ? 0.6 : -5.0;
      }

      const w = ship.weapons[shot.weapon_index][0];
      const ev = expectedShotDamage(shot, w.damage);
      if (shot.target_kind === "squadron") return ev * 1.25;

      const tgt = enemies.get(shot.target_id)!;
      const focusBonus = focus && tgt.id === focus.id ? 20.0 : 0.0;
      const desPaintBonus =
        hasDesignationTrait && !designated.has(tgt.id) ? 14.0 : 0.0;
      const alreadyDesBonus = designated.has(tgt.id) ? 4.0 : 0.0;

      if (w.kind === "ion") {
        if (tgt.disabled) return -10.0;
        const intactInSec = tgt.modules.filter(
          (m) => m[1] > 0 && m[3].includes(shot.chosen_target_sector),
        );
        if (intactInSec.length === 0) return -5.0;
        const firstModId = intactInSec[0][0];
        return focusBonus + desPaintBonus + alreadyDesBonus + ev * (modWeights[firstModId] ?? 1.0);
      }

      const zone = SECTOR_TO_ARMOR_ZONE[shot.chosen_target_sector];
      const armorLeft = tgt.armor[zone] ?? 0;
      const killBonus = armorLeft + tgt.hull <= w.damage ? 12.0 : 0.0;
      const penetrationBonus =
        armorLeft === 0 ? 3.5 : Math.max(0, 3 - armorLeft) * 0.5;
      return focusBonus + desPaintBonus + alreadyDesBonus + ev + killBonus + penetrationBonus;
    };

    const scoreWrapped = (shot: ShotOption): number =>
      escortShotAdjust(obs, ship, shot, score(shot));
    const best = maxBy(validShots, scoreWrapped);
    return scoreWrapped(best) <= 0 ? null : best;
  }
}

export class VanguardFactionBot extends BaseBot {
  static override id = "vanguard_f";
  static override name = "Авангард (Ф)";
  static override description =
    "Штурмовой бот ближнего прорыва: быстро сокращает дистанцию до 1–2 гексов, использует дешёвый форсаж " +
    "и доворот, прикрывается носовой бронёй и добивает ослабленных врагов залпами в упор.";

  private static pickFocus(obs: GameObservation): ShipView | null {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return null;
    if (obs.escort_target_id && obs.player_id === 1) {
      const convoy = enemies.find((e) => e.is_escort_target);
      if (convoy) return convoy;
    }
    const op = enemies.filter((e) => !e.disabled);
    const pool = op.length > 0 ? op : enemies;
    const own = obs.myShips().filter((s) => !s.disabled);
    const refList = own.length > 0 ? own : obs.myShips();
    return minBy(pool, (e) => {
      const avgDist =
        refList.length > 0
          ? refList.reduce((acc, s) => acc + hexDistance(s.pos, e.pos), 0) / refList.length
          : 5;
      const armorMin = Math.min(...Object.values(e.armor));
      return avgDist * 2.4 + e.hull * 1.4 + armorMin * 0.7 - (e.max_hull - e.hull) * 1.5;
    });
  }

  override chooseShipToMove(_obs: GameObservation, unmovedShips: ShipView[]): ShipView {
    return maxBy(unmovedShips, (s) => s.speed + s.energy);
  }

  override chooseShipToActivate(obs: GameObservation, readyShips: ShipView[]): ShipView {
    const focus = VanguardFactionBot.pickFocus(obs);
    if (!focus) return readyShips[0];
    return maxBy(readyShips, (s) => {
      const d = hexDistance(s.pos, focus.pos);
      const closeBonus = d <= 2 ? 100 : d <= 3 ? 50 : 0;
      const dmg = s.weapons.reduce((acc, [w]) => acc + w.damage, 0);
      return closeBonus + dmg + s.energy;
    });
  }

  chooseMovement(
    obs: GameObservation,
    ship: ShipView,
    legalMoves: MoveAction[],
  ): MoveAction {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return legalMoves[0];
    const focus = VanguardFactionBot.pickFocus(obs) ?? enemies[0];
    const astSet = new Set(obs.asteroids.map(hexKey));
    const hasPointBlank = ship.faction_traits.includes("point_blank_barrage");

    return maxBy(legalMoves, (m) => {
      if (m.hits_border || m.hits_asteroid) return -1000.0;
      const remE = ship.energy - m.total_energy_cost;
      const distFocus = hexDistance(m.final_pos, focus.pos);
      const nearestEnemy = minBy(enemies, (e) => hexDistance(m.final_pos, e.pos));
      const spd = hexDistance([0, 0], m.new_velocity);

      const targetDist = hasPointBlank ? 1.5 : 2.0;
      const rangeScore = -Math.abs(distFocus - targetDist) * 7.5 + (distFocus <= 2 ? 22.0 : distFocus <= 3 ? 12.0 : 0.0);
      const inArcFocus = countWeaponsInArc(ship, m.final_pos, m.new_facing, focus, astSet);
      let inArcAny = 0;
      for (const e of enemies) {
        const c = countWeaponsInArc(ship, m.final_pos, m.new_facing, e, astSet);
        if (c > inArcAny) inArcAny = c;
      }

      const hitSecs = relativeSectors(m.final_pos, m.new_facing, nearestEnemy.pos);
      const noseBonus = hitSecs[0] === "Н" ? 7.0 : hitSecs[0] === "НП" || hitSecs[0] === "НЛ" ? 3.0 : -4.0;
      const reserve = minWeaponEnergy(ship);
      const fireReady = remE >= reserve ? 14.0 : -12.0;
      const evasion = spd >= 3 ? 6.0 : 0.0;
      const nxtPos = hexAdd(m.final_pos, m.new_velocity);
      const driftPen =
        hexDistance([0, 0], nxtPos) > obs.map_radius || astSet.has(hexKey(nxtPos))
          ? -125.0
          : 0.0;
      const zoneScore = captureZoneBonus(obs, ship, m.final_pos, 1.15);

      return (
        inArcFocus * 26.0 +
        inArcAny * 8.0 +
        rangeScore +
        noseBonus +
        fireReady +
        evasion +
        zoneScore +
        driftPen +
        remE * 1.5
      );
    });
  }

  chooseEwLevel(obs: GameObservation, ship: ShipView, maxAffordable: number): number {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return 0;
    const astSet = new Set(obs.asteroids.map(hexKey));
    const minD = Math.min(...enemies.map((e) => hexDistance(ship.pos, e.pos)));
    if (minD > 7) return 0;

    let gunReserve = 0;
    for (let wIdx = 0; wIdx < ship.weapons.length; wIdx++) {
      if (wIdx === ship.disabled_weapon_index) continue;
      const [w] = ship.weapons[wIdx];
      const hasTgt = enemies.some(
        (e) =>
          hexDistance(ship.pos, e.pos) <= w.range_max &&
          hasLineOfSight(ship.pos, e.pos, astSet) &&
          relativeSectors(ship.pos, ship.facing, e.pos).some((s) => w.firing_sectors.includes(s)),
      );
      if (hasTgt) gunReserve += w.energy_cost;
    }
    const ewBudget = Math.max(0, ship.energy - Math.min(ship.energy, gunReserve));
    let spent = 0;
    let lvl = 0;
    for (const c of ship.ew_costs.slice(0, Math.min(maxAffordable, 2))) {
      if (spent + c <= ewBudget) {
        spent += c;
        lvl++;
      } else break;
    }
    return lvl;
  }

  chooseShot(
    obs: GameObservation,
    ship: ShipView,
    validShots: ShotOption[],
  ): ShotOption | null {
    if (validShots.length === 0) return null;
    const focus = VanguardFactionBot.pickFocus(obs);
    const enemies = new Map(obs.enemyShips().map((e) => [e.id, e]));
    const hasPointBlank = ship.faction_traits.includes("point_blank_barrage");

    const score = (shot: ShotOption): number => {
      if (shot.target_kind === "asteroid") {
        if (focus && shot.target_pos && segmentHexHitT(ship.pos, focus.pos, shot.target_pos) !== null) {
          return 1.6;
        }
        return asteroidBlocksEnemy(obs, ship, shot.target_pos) ? 0.5 : -5.0;
      }
      const w = ship.weapons[shot.weapon_index][0];
      const bonusDmg =
        hasPointBlank && w.kind === "normal" && shot.target_kind === "ship" && shot.distance <= 2 ? 1 : 0;
      const ev = expectedShotDamage(shot, w.damage + bonusDmg);
      if (shot.target_kind === "squadron") return ev * 1.25;
      const tgt = enemies.get(shot.target_id)!;
      if (w.kind === "ion") {
        if (tgt.disabled) return -10.0;
        const intact = tgt.modules.filter((m) => m[1] > 0 && m[3].includes(shot.chosen_target_sector));
        if (intact.length === 0) return -5.0;
        return ev * 1.7 + (focus && tgt.id === focus.id ? 10.0 : 0.0);
      }
      const zone = SECTOR_TO_ARMOR_ZONE[shot.chosen_target_sector];
      const armorLeft = tgt.armor[zone] ?? 0;
      const killBonus = armorLeft + tgt.hull <= w.damage + bonusDmg ? 14.0 : 0.0;
      const closeBonus = shot.distance <= 2 ? 8.0 : 0.0;
      const focusBonus = focus && tgt.id === focus.id ? 12.0 : 0.0;
      const penBonus = armorLeft === 0 ? 3.5 : Math.max(0, 4 - armorLeft) * 0.5;
      return ev + killBonus + closeBonus + focusBonus + penBonus;
    };

    const scoreWrapped = (shot: ShotOption): number =>
      escortShotAdjust(obs, ship, shot, score(shot));
    const best = maxBy(validShots, scoreWrapped);
    return scoreWrapped(best) <= 0 ? null : best;
  }
}

export class BastionFactionBot extends BaseBot {
  static override id = "bastion_f";
  static override name = "Бастион (Ф)";
  static override description =
    "Осадный бот: не тратит форсаж ради Усиленных переборок (+1 к броне), занимает зоны захвата " +
    "и концентрирует все залпы флота в одну цель под бонус Осадной батареи.";

  private static pickFocus(obs: GameObservation): ShipView | null {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return null;
    if (obs.escort_target_id && obs.player_id === 1) {
      const convoy = enemies.find((e) => e.is_escort_target);
      if (convoy) return convoy;
    }
    const op = enemies.filter((e) => !e.disabled);
    const pool = op.length > 0 ? op : enemies;
    const own = obs.myShips().filter((s) => !s.disabled);
    const refList = own.length > 0 ? own : obs.myShips();

    return minBy(pool, (e) => {
      const avgDist =
        refList.length > 0
          ? refList.reduce((acc, s) => acc + hexDistance(s.pos, e.pos), 0) / refList.length
          : 5;
      const armorSum = Object.values(e.armor).reduce((a, b) => a + b, 0);
      return avgDist * 1.6 + e.hull * 1.3 + armorSum * 0.2 - (e.max_hull - e.hull) * 3.5;
    });
  }

  override chooseShipToMove(_obs: GameObservation, unmovedShips: ShipView[]): ShipView {
    return minBy(unmovedShips, (s) => s.speed);
  }

  override chooseShipToActivate(obs: GameObservation, readyShips: ShipView[]): ShipView {
    const focus = BastionFactionBot.pickFocus(obs);
    if (!focus) return readyShips[0];
    const astSet = new Set(obs.asteroids.map(hexKey));
    return maxBy(readyShips, (s) => {
      const arc = countWeaponsInArc(s, s.pos, s.facing, focus, astSet);
      const minCost = minWeaponEnergy(s);
      return arc * 40 + (s.weapons.length > 1 ? 10 : 0) + s.energy - minCost;
    });
  }

  chooseMovement(
    obs: GameObservation,
    ship: ShipView,
    legalMoves: MoveAction[],
  ): MoveAction {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return legalMoves[0];
    const focus = BastionFactionBot.pickFocus(obs) ?? enemies[0];
    const astSet = new Set(obs.asteroids.map(hexKey));
    const bestR = bestWeaponRange(ship);
    const hasBulkheads = ship.faction_traits.includes("reinforced_bulkheads");

    return maxBy(legalMoves, (m) => {
      if (m.hits_border || m.hits_asteroid) return -1000.0;
      const remE = ship.energy - m.total_energy_cost;
      const distFocus = hexDistance(m.final_pos, focus.pos);
      const nearestEnemy = minBy(enemies, (e) => hexDistance(m.final_pos, e.pos));
      const newSpd = hexDistance([0, 0], m.new_velocity);

      const bulkheadBonus =
        hasBulkheads && !m.afterburner_paid && newSpd <= ship.speed + 1 && !(newSpd > 2)
          ? 14.0
          : hasBulkheads && m.afterburner_paid
            ? -45.0
            : 0.0;

      const desiredRange = Math.min(bestR, 4);
      const rangeScore =
        distFocus <= bestR
          ? 15.0 - Math.abs(distFocus - desiredRange) * 3.5
          : -(distFocus - bestR) * 11.0;

      const inArcFocus = countWeaponsInArc(ship, m.final_pos, m.new_facing, focus, astSet);
      let inArcAny = 0;
      for (const e of enemies) {
        const c = countWeaponsInArc(ship, m.final_pos, m.new_facing, e, astSet);
        if (c > inArcAny) inArcAny = c;
      }

      const hitSecs = relativeSectors(m.final_pos, m.new_facing, nearestEnemy.pos);
      const noseBonus = hitSecs[0] === "Н" ? 4.0 : hitSecs[0] === "НП" || hitSecs[0] === "НЛ" ? 1.5 : -3.0;
      const zoneScore = captureZoneBonus(obs, ship, m.final_pos, 1.5);
      const nxtPos = hexAdd(m.final_pos, m.new_velocity);
      const driftPen =
        hexDistance([0, 0], nxtPos) > obs.map_radius || astSet.has(hexKey(nxtPos))
          ? -140.0
          : 0.0;
      const fireReady = remE >= minWeaponEnergy(ship) ? 14.0 : -12.0;

      return (
        inArcFocus * 24.0 +
        inArcAny * 8.0 +
        zoneScore +
        bulkheadBonus +
        rangeScore +
        noseBonus +
        fireReady +
        driftPen +
        remE * 2.0
      );
    });
  }

  chooseEwLevel(obs: GameObservation, ship: ShipView, maxAffordable: number): number {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return 0;
    const astSet = new Set(obs.asteroids.map(hexKey));
    const threats = enemies.filter((e) => !e.disabled && hexDistance(ship.pos, e.pos) <= 6).length;
    if (threats === 0) return 0;

    let gunReserve = 0;
    for (let wIdx = 0; wIdx < ship.weapons.length; wIdx++) {
      if (wIdx === ship.disabled_weapon_index) continue;
      const [w] = ship.weapons[wIdx];
      const hasTgt = enemies.some(
        (e) =>
          hexDistance(ship.pos, e.pos) <= w.range_max &&
          hasLineOfSight(ship.pos, e.pos, astSet) &&
          relativeSectors(ship.pos, ship.facing, e.pos).some((s) => w.firing_sectors.includes(s)),
      );
      if (hasTgt) gunReserve += w.energy_cost;
    }
    const ewBudget = Math.max(0, ship.energy - Math.min(ship.energy, gunReserve));
    let spent = 0;
    let lvl = 0;
    for (const c of ship.ew_costs.slice(0, Math.min(maxAffordable, threats >= 2 ? 2 : 1))) {
      if (spent + c <= ewBudget) {
        spent += c;
        lvl++;
      } else break;
    }
    return lvl;
  }

  chooseShot(
    obs: GameObservation,
    ship: ShipView,
    validShots: ShotOption[],
  ): ShotOption | null {
    if (validShots.length === 0) return null;
    const focus = BastionFactionBot.pickFocus(obs);
    const enemies = new Map(obs.enemyShips().map((e) => [e.id, e]));

    const score = (shot: ShotOption): number => {
      if (shot.target_kind === "asteroid") {
        if (focus && shot.target_pos && segmentHexHitT(ship.pos, focus.pos, shot.target_pos) !== null) {
          return 1.8;
        }
        return asteroidBlocksEnemy(obs, ship, shot.target_pos) ? 0.6 : -5.0;
      }
      const w = ship.weapons[shot.weapon_index][0];
      const ev = expectedShotDamage(shot, w.damage);
      if (shot.target_kind === "squadron") return ev * 1.3;
      const tgt = enemies.get(shot.target_id)!;
      const focusBonus = focus && tgt.id === focus.id ? 26.0 : 0.0;
      if (w.kind === "ion") {
        if (tgt.disabled) return -10.0;
        const intact = tgt.modules.filter((m) => m[1] > 0 && m[3].includes(shot.chosen_target_sector));
        if (intact.length === 0) return -5.0;
        return focusBonus + ev * 1.9;
      }
      const zone = SECTOR_TO_ARMOR_ZONE[shot.chosen_target_sector];
      const armorLeft = tgt.armor[zone] ?? 0;
      const killBonus = armorLeft + tgt.hull <= w.damage ? 12.0 : 0.0;
      const penBonus = armorLeft === 0 ? 3.5 : Math.max(0, 4 - armorLeft) * 0.5;
      return focusBonus + ev + killBonus + penBonus;
    };

    const scoreWrapped = (shot: ShotOption): number =>
      escortShotAdjust(obs, ship, shot, score(shot));
    const best = maxBy(validShots, scoreWrapped);
    return scoreWrapped(best) <= 0 ? null : best;
  }
}

export class PhantomsFactionBot extends BaseBot {
  static override id = "phantoms_f";
  static override name = "Призраки (Ф)";
  static override description =
    "Бот РЭБ и подавления: держит скорость ≥3 ради уклонения, активирует бесплатный 1-й уровень РЭБ " +
    "и первым делом подавляет вражеских стрелков ионами, после чего добивает рельсой.";

  private static pickIonTarget(obs: GameObservation): ShipView | null {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return null;
    if (obs.escort_target_id && obs.player_id === 1) {
      const convoy = enemies.find((e) => e.is_escort_target);
      if (convoy) return convoy;
    }
    const op = enemies.filter((e) => !e.disabled);
    const pool = op.length > 0 ? op : enemies;
    return maxBy(pool, (e) => {
      const dmgThreat = e.weapons.reduce((acc, [w]) => acc + w.damage * w.max_shots_per_round, 0);
      return dmgThreat * 2.0 - (e.activated_this_round ? 4.0 : 0.0) - e.hull * 0.4;
    });
  }

  override chooseShipToMove(_obs: GameObservation, unmovedShips: ShipView[]): ShipView {
    return maxBy(unmovedShips, (s) => s.energy + s.max_ew);
  }

  override chooseShipToActivate(_obs: GameObservation, readyShips: ShipView[]): ShipView {
    // Activate ion disruptors first to suppress/disable before kinetic stalker finishes
    return maxBy(readyShips, (s) => {
      const hasHeavyIon = s.weapons.some(([w]) => w.kind === "ion" && w.damage >= 3) ? 100 : 0;
      return hasHeavyIon + s.energy;
    });
  }

  chooseMovement(
    obs: GameObservation,
    ship: ShipView,
    legalMoves: MoveAction[],
  ): MoveAction {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return legalMoves[0];
    const focus = PhantomsFactionBot.pickIonTarget(obs) ?? enemies[0];
    const astSet = new Set(obs.asteroids.map(hexKey));
    const bestR = bestWeaponRange(ship);

    return maxBy(legalMoves, (m) => {
      if (m.hits_border || m.hits_asteroid) return -1000.0;
      const remE = ship.energy - m.total_energy_cost;
      const spd = hexDistance([0, 0], m.new_velocity);
      const distFocus = hexDistance(m.final_pos, focus.pos);
      const nearestEnemy = minBy(enemies, (e) => hexDistance(m.final_pos, e.pos));
      const distNearest = hexDistance(m.final_pos, nearestEnemy.pos);

      const speedBonus = spd >= 3 ? 20.0 : spd === 2 ? 4.0 : -8.0;
      const desiredRange = Math.min(bestR, 4);
      const rangeScore =
        distFocus <= bestR
          ? 14.0 - Math.abs(distFocus - desiredRange) * 3.5
          : -(distFocus - bestR) * 12.0;
      const tooClosePen = distNearest <= 1 ? -10.0 : 0.0;

      const inArcFocus = countWeaponsInArc(ship, m.final_pos, m.new_facing, focus, astSet);
      let inArcAny = 0;
      for (const e of enemies) {
        const c = countWeaponsInArc(ship, m.final_pos, m.new_facing, e, astSet);
        if (c > inArcAny) inArcAny = c;
      }

      const targetHitSecs = relativeSectors(focus.pos, focus.facing, m.final_pos);
      const flankBonus = targetHitSecs.some((s) => s === "К" || s === "КП" || s === "КЛ") ? 7.0 : 0.0;
      const zoneScore = captureZoneBonus(obs, ship, m.final_pos, 1.2);
      const fireReady = remE >= minWeaponEnergy(ship) ? 14.0 : -12.0;
      const nxtPos = hexAdd(m.final_pos, m.new_velocity);
      const driftPen =
        hexDistance([0, 0], nxtPos) > obs.map_radius || astSet.has(hexKey(nxtPos))
          ? -130.0
          : 0.0;

      return (
        inArcFocus * 22.0 +
        inArcAny * 8.0 +
        speedBonus +
        rangeScore +
        tooClosePen +
        flankBonus +
        zoneScore +
        fireReady +
        driftPen +
        remE * 2.0
      );
    });
  }

  chooseEwLevel(obs: GameObservation, ship: ShipView, maxAffordable: number): number {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return 0;
    const astSet = new Set(obs.asteroids.map(hexKey));
    const threats = enemies.filter((e) => !e.disabled && hexDistance(ship.pos, e.pos) <= 7).length;
    if (threats === 0) return ship.ew_costs[0] === 0 && maxAffordable >= 1 ? 1 : 0;

    let gunReserve = 0;
    for (let wIdx = 0; wIdx < ship.weapons.length; wIdx++) {
      if (wIdx === ship.disabled_weapon_index) continue;
      const [w] = ship.weapons[wIdx];
      const hasTgt = enemies.some(
        (e) =>
          hexDistance(ship.pos, e.pos) <= w.range_max &&
          hasLineOfSight(ship.pos, e.pos, astSet) &&
          relativeSectors(ship.pos, ship.facing, e.pos).some((s) => w.firing_sectors.includes(s)),
      );
      if (hasTgt) gunReserve += w.energy_cost;
    }
    const ewBudget = Math.max(0, ship.energy - Math.min(ship.energy, gunReserve));
    let spent = 0;
    let lvl = 0;
    for (const c of ship.ew_costs.slice(0, maxAffordable)) {
      if (spent + c <= ewBudget) {
        spent += c;
        lvl++;
      } else break;
    }
    return lvl;
  }

  chooseShot(
    obs: GameObservation,
    ship: ShipView,
    validShots: ShotOption[],
  ): ShotOption | null {
    if (validShots.length === 0) return null;
    const enemies = new Map(obs.enemyShips().map((e) => [e.id, e]));
    const opEnemies = obs.enemyShips().filter((e) => !e.disabled);
    const killPool = opEnemies.length > 0 ? opEnemies : obs.enemyShips();
    const killFocus =
      killPool.length > 0
        ? minBy(killPool, (e) => e.hull * 1.6 + Math.min(...Object.values(e.armor)) - (e.max_hull - e.hull) * 2.5)
        : null;
    const modWeights: Record<string, number> = {
      reactor: 2.6,
      weapons: 2.2,
      sensors: 1.8,
      ew: 1.5,
      engine: 1.4,
    };

    const score = (shot: ShotOption): number => {
      if (shot.target_kind === "asteroid") {
        if (killFocus && shot.target_pos && segmentHexHitT(ship.pos, killFocus.pos, shot.target_pos) !== null) {
          return 1.6;
        }
        return asteroidBlocksEnemy(obs, ship, shot.target_pos) ? 0.6 : -5.0;
      }
      const w = ship.weapons[shot.weapon_index][0];
      const ev = expectedShotDamage(shot, w.damage);
      if (shot.target_kind === "squadron") return ev * 1.35;
      const tgt = enemies.get(shot.target_id)!;
      if (w.kind === "ion") {
        if (tgt.disabled) return -10.0;
        const intact = tgt.modules.filter((m) => m[1] > 0 && m[3].includes(shot.chosen_target_sector));
        if (intact.length === 0) return -5.0;
        const firstMod = intact[0][0];
        const unactivatedBonus = !tgt.activated_this_round ? 6.0 : 0.0;
        const focusIonBonus = killFocus && tgt.id === killFocus.id ? 6.0 : 0.0;
        return unactivatedBonus + focusIonBonus + ev * (modWeights[firstMod] ?? 1.0);
      }
      const zone = SECTOR_TO_ARMOR_ZONE[shot.chosen_target_sector];
      const armorLeft = tgt.armor[zone] ?? 0;
      const killBonus = armorLeft + tgt.hull <= w.damage ? 14.0 : 0.0;
      const focusBonus = killFocus && tgt.id === killFocus.id ? 14.0 : 0.0;
      const disabledBonus = tgt.disabled ? 4.0 : 0.0;
      const penBonus = armorLeft === 0 ? 3.5 : Math.max(0, 3 - armorLeft) * 0.5;
      return focusBonus + ev + killBonus + disabledBonus + penBonus;
    };

    const scoreWrapped = (shot: ShotOption): number =>
      escortShotAdjust(obs, ship, shot, score(shot));
    const best = maxBy(validShots, scoreWrapped);
    return scoreWrapped(best) <= 0 ? null : best;
  }
}

export class HiveFactionBot extends BaseBot {
  static override id = "hive_f";
  static override name = "Улей (Ф)";
  static override description =
    "Авианосный роевой бот: держит носители на безопасной дистанции и за укрытиями, " +
    "направляет звенья истребителей в упор к опасным кораблям для помех и атак.";

  override chooseShipToMove(_obs: GameObservation, unmovedShips: ShipView[]): ShipView {
    return minBy(unmovedShips, (s) => (s.weapons.length <= 1 ? -10 : s.speed));
  }

  override chooseFighterMove(
    obs: GameObservation,
    _carrier: ShipView,
    squadron: FighterSquadron,
    reachableHexes: HexCoord[],
  ): HexCoord {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return squadron.pos;
    const op = enemies.filter((e) => !e.disabled);
    const pool = op.length > 0 ? op : enemies;

    // Prefer operational high-threat or damaged enemy close enough to harass with swarm interference
    const target = minBy(pool, (e) => {
      const d = hexDistance(squadron.pos, e.pos);
      const armorTotal = Object.values(e.armor).reduce((a, b) => a + b, 0);
      return d * 2.5 + armorTotal * 0.4 + e.hull * 0.6;
    });

    return minBy(reachableHexes, (h) => {
      const d = hexDistance(h, target.pos);
      const interfere = d <= 1 ? -4.0 : 0.0;
      return d * 3.0 + interfere;
    });
  }

  chooseMovement(
    obs: GameObservation,
    ship: ShipView,
    legalMoves: MoveAction[],
  ): MoveAction {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return legalMoves[0];
    const astSet = new Set(obs.asteroids.map(hexKey));
    const isCarrier = ship.weapons.length <= 1 && ship.ship_class === "Носитель";
    const nearestThreat = minBy(enemies, (e) => hexDistance(ship.pos, e.pos));
    const bestR = bestWeaponRange(ship);

    return maxBy(legalMoves, (m) => {
      if (m.hits_border || m.hits_asteroid) return -1000.0;
      const remE = ship.energy - m.total_energy_cost;
      const distNearest = hexDistance(m.final_pos, nearestThreat.pos);
      const spd = hexDistance([0, 0], m.new_velocity);

      let rangeScore: number;
      if (isCarrier) {
        // Stay safe at 5..8 hexes while keeping fighters active
        rangeScore =
          distNearest >= 5 && distNearest <= 8
            ? 22.0
            : distNearest < 5
              ? -(5 - distNearest) * 13.0
              : -(distNearest - 8) * 6.0;
      } else {
        rangeScore =
          distNearest <= bestR
            ? 14.0 - Math.abs(distNearest - 3) * 3.5
            : -(distNearest - bestR) * 10.0;
      }

      const inArc = countWeaponsInArc(ship, m.final_pos, m.new_facing, nearestThreat, astSet);
      const hitSecs = relativeSectors(m.final_pos, m.new_facing, nearestThreat.pos);
      const noseBonus = hitSecs[0] === "Н" ? 4.0 : hitSecs[0] === "НП" || hitSecs[0] === "НЛ" ? 1.5 : -3.0;
      const zoneScore = captureZoneBonus(obs, ship, m.final_pos, isCarrier ? 0.65 : 1.25);
      const speedBonus = !isCarrier && spd >= 3 ? 6.0 : isCarrier && spd <= 2 ? 4.0 : 0.0;
      const nxtPos = hexAdd(m.final_pos, m.new_velocity);
      const driftPen =
        hexDistance([0, 0], nxtPos) > obs.map_radius || astSet.has(hexKey(nxtPos))
          ? -140.0
          : 0.0;

      return (
        rangeScore +
        inArc * (isCarrier ? 10.0 : 22.0) +
        noseBonus +
        zoneScore +
        speedBonus +
        driftPen +
        remE * 2.0
      );
    });
  }

  chooseEwLevel(obs: GameObservation, ship: ShipView, maxAffordable: number): number {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return 0;
    const minD = Math.min(...enemies.map((e) => hexDistance(ship.pos, e.pos)));
    if (minD > 8) return 0;
    const isCarrier = ship.ship_class === "Носитель";
    const reserve = isCarrier ? 0 : minWeaponEnergy(ship);
    let spent = 0;
    let lvl = 0;
    for (const c of ship.ew_costs.slice(0, maxAffordable)) {
      if (ship.energy - (spent + c) >= reserve) {
        spent += c;
        lvl++;
      } else break;
    }
    return lvl;
  }

  chooseShot(
    obs: GameObservation,
    ship: ShipView,
    validShots: ShotOption[],
  ): ShotOption | null {
    if (validShots.length === 0) return null;
    const enemies = new Map(obs.enemyShips().map((e) => [e.id, e]));

    const score = (shot: ShotOption): number => {
      if (shot.target_kind === "asteroid") {
        return asteroidBlocksEnemy(obs, ship, shot.target_pos) ? 0.5 : -5.0;
      }
      const w = ship.weapons[shot.weapon_index][0];
      const ev = expectedShotDamage(shot, w.damage);
      if (shot.target_kind === "squadron") return ev * 1.4;
      const tgt = enemies.get(shot.target_id)!;
      if (w.kind === "ion") {
        if (tgt.disabled) return -10.0;
        const intact = tgt.modules.filter((m) => m[1] > 0 && m[3].includes(shot.chosen_target_sector));
        return intact.length > 0 ? ev * 1.6 : -5.0;
      }
      const zone = SECTOR_TO_ARMOR_ZONE[shot.chosen_target_sector];
      const armorLeft = tgt.armor[zone] ?? 0;
      const killBonus = armorLeft + tgt.hull <= w.damage ? 10.0 : 0.0;
      return ev + killBonus + (armorLeft === 0 ? 3.0 : 0.0);
    };

    const scoreWrapped = (shot: ShotOption): number =>
      escortShotAdjust(obs, ship, shot, score(shot));
    const best = maxBy(validShots, scoreWrapped);
    return scoreWrapped(best) <= 0 ? null : best;
  }
}

export class CorsairsFactionBot extends BaseBot {
  static override id = "corsairs_f";
  static override name = "Корсары (Ф)";
  static override description =
    "Рейдерский бот: кружит на высокой скорости (≥3) ради Скользящего маневра, " +
    "разворачивает к цели бортовые секторы (НП/КП/НЛ/КЛ) и усиливает Бортовой залп.";

  private static pickTarget(obs: GameObservation): ShipView | null {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return null;
    if (obs.escort_target_id && obs.player_id === 1) {
      const convoy = enemies.find((e) => e.is_escort_target);
      if (convoy) return convoy;
    }
    const op = enemies.filter((e) => !e.disabled);
    const pool = op.length > 0 ? op : enemies;
    return minBy(pool, (e) => e.hull * 1.5 + Math.min(...Object.values(e.armor)));
  }

  override chooseShipToMove(_obs: GameObservation, unmovedShips: ShipView[]): ShipView {
    return maxBy(unmovedShips, (s) => s.speed + s.energy);
  }

  chooseMovement(
    obs: GameObservation,
    ship: ShipView,
    legalMoves: MoveAction[],
  ): MoveAction {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return legalMoves[0];
    const focus = CorsairsFactionBot.pickTarget(obs) ?? enemies[0];
    const astSet = new Set(obs.asteroids.map(hexKey));
    const bestR = bestWeaponRange(ship);
    const hasBroadside = ship.faction_traits.includes("broadside_salvo");

    return maxBy(legalMoves, (m) => {
      if (m.hits_border || m.hits_asteroid) return -1000.0;
      const remE = ship.energy - m.total_energy_cost;
      const spd = hexDistance([0, 0], m.new_velocity);
      const distFocus = hexDistance(m.final_pos, focus.pos);

      const speedBonus = spd >= 3 ? 18.0 : spd === 2 ? 8.0 : -6.0;
      const desiredRange = Math.min(bestR, 4);
      const rangeScore =
        distFocus <= bestR
          ? 14.0 - Math.abs(distFocus - desiredRange) * 3.0
          : -(distFocus - bestR) * 11.0;

      const inArcFocus = countWeaponsInArc(ship, m.final_pos, m.new_facing, focus, astSet);
      let inArcAny = 0;
      for (const e of enemies) {
        const c = countWeaponsInArc(ship, m.final_pos, m.new_facing, e, astSet);
        if (c > inArcAny) inArcAny = c;
      }

      // Broadside angle bonus when target sits in НП / КП / НЛ / КЛ at speed >= 2
      const fireSecs = relativeSectors(m.final_pos, m.new_facing, focus.pos);
      const isSideArc = fireSecs.some((s) => s === "НП" || s === "КП" || s === "НЛ" || s === "КЛ");
      const broadsidePosBonus = hasBroadside && spd >= 2 && isSideArc ? 12.0 : 0.0;

      const zoneScore = captureZoneBonus(obs, ship, m.final_pos, 0.9);
      const fireReady = remE >= minWeaponEnergy(ship) ? 14.0 : -12.0;
      const nxtPos = hexAdd(m.final_pos, m.new_velocity);
      const driftPen =
        hexDistance([0, 0], nxtPos) > obs.map_radius || astSet.has(hexKey(nxtPos))
          ? -135.0
          : 0.0;

      return (
        inArcFocus * 24.0 +
        inArcAny * 8.0 +
        broadsidePosBonus +
        speedBonus +
        rangeScore +
        zoneScore +
        fireReady +
        driftPen +
        remE * 1.8
      );
    });
  }

  chooseEwLevel(obs: GameObservation, ship: ShipView, maxAffordable: number): number {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) return 0;
    const astSet = new Set(obs.asteroids.map(hexKey));
    const threats = enemies.filter((e) => !e.disabled && hexDistance(ship.pos, e.pos) <= 7).length;
    if (threats === 0) return 0;

    let gunReserve = 0;
    for (let wIdx = 0; wIdx < ship.weapons.length; wIdx++) {
      if (wIdx === ship.disabled_weapon_index) continue;
      const [w] = ship.weapons[wIdx];
      const hasTgt = enemies.some(
        (e) =>
          hexDistance(ship.pos, e.pos) <= w.range_max &&
          hasLineOfSight(ship.pos, e.pos, astSet) &&
          relativeSectors(ship.pos, ship.facing, e.pos).some((s) => w.firing_sectors.includes(s)),
      );
      if (hasTgt) gunReserve += w.energy_cost;
    }
    const ewBudget = Math.max(0, ship.energy - Math.min(ship.energy, gunReserve));
    let spent = 0;
    let lvl = 0;
    for (const c of ship.ew_costs.slice(0, Math.min(maxAffordable, 2))) {
      if (spent + c <= ewBudget) {
        spent += c;
        lvl++;
      } else break;
    }
    return lvl;
  }

  chooseShot(
    obs: GameObservation,
    ship: ShipView,
    validShots: ShotOption[],
  ): ShotOption | null {
    if (validShots.length === 0) return null;
    const focus = CorsairsFactionBot.pickTarget(obs);
    const enemies = new Map(obs.enemyShips().map((e) => [e.id, e]));
    const hasBroadside = ship.faction_traits.includes("broadside_salvo");

    const score = (shot: ShotOption): number => {
      if (shot.target_kind === "asteroid") {
        if (focus && shot.target_pos && segmentHexHitT(ship.pos, focus.pos, shot.target_pos) !== null) {
          return 1.6;
        }
        return asteroidBlocksEnemy(obs, ship, shot.target_pos) ? 0.5 : -5.0;
      }
      const w = ship.weapons[shot.weapon_index][0];
      const isSideShot =
        hasBroadside &&
        ship.speed >= 2 &&
        ["НП", "КП", "КЛ", "НЛ"].includes(shot.chosen_firing_sector);
      const bonusDmg = isSideShot && w.kind === "normal" && shot.target_kind === "ship" ? 1 : 0;
      const ev = expectedShotDamage(shot, w.damage + bonusDmg);
      if (shot.target_kind === "squadron") return ev * 1.25;
      const tgt = enemies.get(shot.target_id)!;
      const focusBonus = focus && tgt.id === focus.id ? 14.0 : 0.0;
      if (w.kind === "ion") {
        if (tgt.disabled) return -10.0;
        const intact = tgt.modules.filter((m) => m[1] > 0 && m[3].includes(shot.chosen_target_sector));
        return intact.length > 0 ? focusBonus + ev * 1.8 : -5.0;
      }
      const zone = SECTOR_TO_ARMOR_ZONE[shot.chosen_target_sector];
      const armorLeft = tgt.armor[zone] ?? 0;
      const killBonus = armorLeft + tgt.hull <= w.damage + bonusDmg ? 12.0 : 0.0;
      const penBonus = armorLeft === 0 ? 3.5 : Math.max(0, 3 - armorLeft) * 0.5;
      return focusBonus + ev + killBonus + penBonus + (isSideShot ? 2.0 : 0.0);
    };

    const scoreWrapped = (shot: ShotOption): number =>
      escortShotAdjust(obs, ship, shot, score(shot));
    const best = maxBy(validShots, scoreWrapped);
    return scoreWrapped(best) <= 0 ? null : best;
  }
}

export interface BotConstructor {
  id: string;
  name: string;
  description: string;
  new (seed?: number | null): BaseBot;
}

export const BOT_REGISTRY: Record<string, BotConstructor> = {
  sniper_f: SniperFactionBot,
  vanguard_f: VanguardFactionBot,
  bastion_f: BastionFactionBot,
  phantoms_f: PhantomsFactionBot,
  hive_f: HiveFactionBot,
  corsairs_f: CorsairsFactionBot,
};

export const LEGACY_BOT_REGISTRY: Record<string, BotConstructor> = {
  lookahead: LookaheadTacticalBot,
  formation_focus: FormationFocusBot,
  aggressive: AggressiveBrawlerBot,
  kiter: KitingSniperBot,
  ion_hunter: IonHunterBot,
  turret_drift: TurretDriftBot,
  random: RandomBot,
};

export function createBot(botId: string, seed?: number | null): BaseBot {
  const Cls = BOT_REGISTRY[botId] ?? LEGACY_BOT_REGISTRY[botId];
  if (!Cls) {
    throw new Error(
      `Unknown bot_id: ${botId}. Available: ${Object.keys(BOT_REGISTRY).join(", ")}`,
    );
  }
  if (Cls === RandomBot) {
    return new RandomBot(seed);
  }
  return new Cls();
}

export function listBotsSummary(): Array<{ id: string; name: string; description: string }> {
  return Object.values(BOT_REGISTRY).map((Cls) => ({
    id: Cls.id,
    name: Cls.name,
    description: Cls.description,
  }));
}
