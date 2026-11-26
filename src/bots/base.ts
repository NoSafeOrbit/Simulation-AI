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
}
