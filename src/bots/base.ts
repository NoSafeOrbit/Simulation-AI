import { hexDistance, type HexCoord } from "../hex_math.ts";
import type {
  FighterSquadron,
  GameObservation,
  MoveAction,
  ShipView,
  ShotOption,
} from "../models.ts";

export abstract class BaseBot {
  static id = "base";
  static name = "Base Bot";
  static description = "";

  abstract chooseMovement(
    obs: GameObservation,
    ship: ShipView,
    legalMoves: MoveAction[],
  ): MoveAction;

  abstract chooseEwLevel(
    obs: GameObservation,
    ship: ShipView,
    maxAffordable: number,
  ): number;

  abstract chooseShot(
    obs: GameObservation,
    ship: ShipView,
    validShots: ShotOption[],
  ): ShotOption | null;

  chooseShipToMove(_obs: GameObservation, unmovedShips: ShipView[]): ShipView {
    return unmovedShips[0];
  }

  chooseShipToActivate(_obs: GameObservation, readyShips: ShipView[]): ShipView {
    return readyShips[0];
  }

  chooseDisabledWeapon(_obs: GameObservation, ship: ShipView): number {
    if (ship.weapons.length <= 1) {
      return 0;
    }
    let bestIdx = 0;
    let bestScore = Infinity;
    for (let idx = 0; idx < ship.weapons.length; idx++) {
      const w = ship.weapons[idx][0];
      const sc = w.damage * w.max_shots_per_round;
      if (sc < bestScore) {
        bestScore = sc;
        bestIdx = idx;
      }
    }
    return bestIdx;
  }

  chooseFighterMove(
    obs: GameObservation,
    _carrier: ShipView,
    squadron: FighterSquadron,
    reachableHexes: HexCoord[],
  ): HexCoord {
    const enemies = obs.enemyShips();
    if (enemies.length === 0) {
      return squadron.pos;
    }
    let nearest = enemies[0];
    let nearestDist = hexDistance(squadron.pos, nearest.pos);
    for (let i = 1; i < enemies.length; i++) {
      const d = hexDistance(squadron.pos, enemies[i].pos);
      if (d < nearestDist) {
        nearestDist = d;
        nearest = enemies[i];
      }
    }
    let bestHex = reachableHexes[0];
    let bestDist = hexDistance(bestHex, nearest.pos);
    for (let i = 1; i < reachableHexes.length; i++) {
      const d = hexDistance(reachableHexes[i], nearest.pos);
      if (d < bestDist) {
        bestDist = d;
        bestHex = reachableHexes[i];
      }
    }
    return bestHex;
  }

  chooseEscortBoost(
    obs: GameObservation,
    target: ShipView,
    eligibleEscorts: ShipView[],
  ): ShipView | null {
    if (eligibleEscorts.length === 0 || !obs.escort_destination) return null;
    const distToGoal = hexDistance(target.pos, obs.escort_destination);
    if (distToGoal <= 2) {
      return eligibleEscorts.reduce((best, s) => (s.energy > best.energy ? s : best), eligibleEscorts[0]);
    }
    const enemies = obs.enemyShips().filter((e) => !e.disabled);
    const nearestThreatDist =
      enemies.length > 0 ? Math.min(...enemies.map((e) => hexDistance(target.pos, e.pos))) : 99;
    if (nearestThreatDist >= 3) {
      const rich = eligibleEscorts.filter((s) => s.energy >= 6);
      if (rich.length > 0) {
        return rich.reduce((best, s) => (s.energy > best.energy ? s : best), rich[0]);
      }
    }
    return null;
  }

  chooseEscortLivingShield(
    _obs: GameObservation,
    target: ShipView,
    incomingDamage: number,
    targetSector: string,
    eligibleEscorts: ShipView[],
  ): ShipView | null {
    if (eligibleEscorts.length === 0) return null;
    if (incomingDamage <= 2 && target.hull > 6) return null;
    const zoneMap: Record<string, string> = {
      "Н": "Н",
      "НП": "ПБ",
      "КП": "ПБ",
      "К": "К",
      "КЛ": "ЛБ",
      "НЛ": "ЛБ",
    };
    const zone = zoneMap[targetSector] ?? "Н";
    const candidates = eligibleEscorts.filter((s) => {
      const armorVal = s.armor[zone] ?? 0;
      return armorVal + s.hull >= incomingDamage + 4 && (armorVal >= 3 || target.hull <= 5);
    });
    if (candidates.length === 0) return null;
    return candidates.reduce(
      (best, s) =>
        (s.armor[zone] ?? 0) + s.hull > (best.armor[zone] ?? 0) + best.hull ? s : best,
      candidates[0],
    );
  }
}
