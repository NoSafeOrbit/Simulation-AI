import type { HexCoord } from "./hex_math.ts";

export type RuleStatus = "approved" | "for_testing" | "draft_proposal";

export interface WeaponSpec {
  id: string;
  name: string;
  kind: "normal" | "ion";
  range_max: number;
  spread: number;
  damage: number;
  energy_cost: number;
  firing_sectors: readonly string[];
  max_shots_per_round: number;
  status: RuleStatus;
  note: string;
}

export interface ModuleSpec {
  id: string; // sensors | ew | weapons | engine | reactor
  name: string;
  max_hp: number;
  sectors: readonly string[];
}

export interface ShipTemplate {
  id: string;
  name: string;
  ship_class: string;
  fleet_cost: number;
  status: RuleStatus;
  status_note: string;
  base_max_speed: number;
  afterburner_max_speed: number;
  thrust: number;
  maneuverability: number;
  afterburner_cost: number;
  extra_turn_cost: number;
  energy_pool: number;
  max_ew: number;
  ew_costs: readonly number[];
  armor: Record<string, number>;
  max_hull: number;
  modules: readonly ModuleSpec[];
  weapons: readonly WeaponSpec[];
  has_hangar: boolean;
  squadron_count: number;
  faction_traits?: readonly string[];
  is_escort_target?: boolean;
}

export interface WeaponRuntime {
  spec: WeaponSpec;
  shots_fired_this_round: number;
}

export class ModuleRuntime {
  spec: ModuleSpec;
  hp: number;

  constructor(spec: ModuleSpec, hp: number) {
    this.spec = spec;
    this.hp = hp;
  }

  get isDamaged(): boolean {
    return this.hp > 0 && this.hp <= Math.floor(this.spec.max_hp / 2);
  }

  get isDisabled(): boolean {
    return this.hp <= 0;
  }
}

export class FighterSquadron {
  id: string;
  owner_id: number;
  carrier_id: string;
  state: "in_carrier" | "deployed" | "repairing" | "destroyed";
  pos: HexCoord;
  fighter_hps: number[];
  ew_level: number;
  repair_turns_left: number;
  moved_this_round: boolean;
  attacked_this_round: boolean;

  constructor(params: {
    id: string;
    owner_id: number;
    carrier_id: string;
    state?: "in_carrier" | "deployed" | "repairing" | "destroyed";
    pos?: HexCoord;
    fighter_hps?: number[];
    ew_level?: number;
    repair_turns_left?: number;
  }) {
    this.id = params.id;
    this.owner_id = params.owner_id;
    this.carrier_id = params.carrier_id;
    this.state = params.state ?? "in_carrier";
    this.pos = params.pos ?? [0, 0];
    this.fighter_hps = params.fighter_hps ?? [2, 2, 2];
    this.ew_level = params.ew_level ?? 4;
    this.repair_turns_left = params.repair_turns_left ?? 0;
    this.moved_this_round = false;
    this.attacked_this_round = false;
  }

  get aliveCount(): number {
    return this.fighter_hps.reduce((acc, hp) => acc + (hp > 0 ? 1 : 0), 0);
  }
}

export interface ShipStats {
  shots_fired: number;
  hits: number;
  glancing_hits: number;
  misses: number;
  normal_damage_dealt: number;
  ion_damage_dealt: number;
  damage_taken_armor: number;
  damage_taken_hull: number;
  ion_damage_taken: number;
  fighters_killed: number;
  border_collisions: number;
  asteroid_collisions: number;
}

export class Ship {
  id: string;
  name: string;
  template: ShipTemplate;
  owner_id: number;
  pos: HexCoord;
  facing: number;
  velocity: HexCoord;
  energy: number;
  ew_level: number;
  armor: Record<string, number>;
  hull: number;
  modules: ModuleRuntime[];
  weapons: WeaponRuntime[];
  disabled_weapon_index: number | null;
  destroyed: boolean;
  disabled: boolean;
  moved_this_round: boolean;
  activated_this_round: boolean;
  afterburner_used_this_round: boolean;
  thrust_spent_this_round: number;
  energy_drain_next_round: number;
  bulkhead_hits_this_round: number;
  stats: ShipStats;

  constructor(params: {
    id: string;
    name: string;
    template: ShipTemplate;
    owner_id: number;
    pos: HexCoord;
    facing: number;
    velocity?: HexCoord;
    energy?: number;
    ew_level?: number;
    armor?: Record<string, number>;
    hull?: number;
    modules?: ModuleRuntime[];
    weapons?: WeaponRuntime[];
  }) {
    this.id = params.id;
    this.name = params.name;
    this.template = params.template;
    this.owner_id = params.owner_id;
    this.pos = params.pos;
    this.facing = params.facing;
    this.velocity = params.velocity ?? [0, 0];
    this.energy = params.energy ?? 0;
    this.ew_level = params.ew_level ?? 0;
    this.armor = params.armor ?? {};
    this.hull = params.hull ?? 0;
    this.modules = params.modules ?? [];
    this.weapons = params.weapons ?? [];
    this.disabled_weapon_index = null;
    this.destroyed = false;
    this.disabled = false;
    this.moved_this_round = false;
    this.activated_this_round = false;
    this.afterburner_used_this_round = false;
    this.thrust_spent_this_round = 0;
    this.energy_drain_next_round = 0;
    this.bulkhead_hits_this_round = 0;
    this.stats = {
      shots_fired: 0,
      hits: 0,
      glancing_hits: 0,
      misses: 0,
      normal_damage_dealt: 0,
      ion_damage_dealt: 0,
      damage_taken_armor: 0,
      damage_taken_hull: 0,
      ion_damage_taken: 0,
      fighters_killed: 0,
      border_collisions: 0,
      asteroid_collisions: 0,
    };
  }

  get isOperational(): boolean {
    return !this.destroyed && !this.disabled;
  }

  getModule(moduleId: string): ModuleRuntime | undefined {
    return this.modules.find((m) => m.spec.id === moduleId);
  }
}

export interface MoveAction {
  new_velocity: HexCoord;
  new_facing: number;
  thrust_spent: number;
  afterburner_paid: boolean;
  extra_turn_cost: number;
  total_energy_cost: number;
  final_pos: HexCoord;
  hits_border: boolean;
  hits_asteroid: boolean;
  asteroid_pos: HexCoord | null;
  impact_speed: number;
}

export interface ShotOption {
  weapon_index: number;
  weapon_id: string;
  target_id: string;
  target_kind: "ship" | "squadron" | "asteroid";
  chosen_target_sector: string;
  chosen_firing_sector: string;
  distance: number;
  difficulty: number;
  effective_difficulty: number;
  energy_cost: number;
  target_pos: HexCoord | null;
}

export interface ShipView {
  id: string;
  name: string;
  ship_class: string;
  owner_id: number;
  pos: HexCoord;
  facing: number;
  velocity: HexCoord;
  speed: number;
  energy: number;
  energy_pool: number;
  ew_level: number;
  max_ew: number;
  ew_costs: number[];
  armor: Record<string, number>;
  hull: number;
  max_hull: number;
  modules: Array<[string, number, number, readonly string[]]>;
  weapons: Array<[WeaponSpec, number]>;
  disabled_weapon_index: number | null;
  destroyed: boolean;
  disabled: boolean;
  moved_this_round: boolean;
  activated_this_round: boolean;
  thrust_spent_this_round: number;
  faction_traits: readonly string[];
  is_escort_target?: boolean;
}

export interface SquadronView {
  id: string;
  owner_id: number;
  carrier_id: string;
  state: string;
  pos: HexCoord;
  alive_count: number;
  ew_level: number;
  fighter_hps: number[];
  repair_turns_left: number;
}

export class GameObservation {
  round_num: number;
  phase: string;
  player_id: number;
  map_radius: number;
  ships: ShipView[];
  squadrons: SquadronView[];
  rules: Record<string, unknown>;
  asteroids: HexCoord[];
  capture_zones: HexCoord[];
  capture_scores: [number, number];
  designated_targets: string[];
  escort_target_id: string | null;
  escort_destination: HexCoord | null;

  constructor(params: {
    round_num: number;
    phase: string;
    player_id: number;
    map_radius: number;
    ships: ShipView[];
    squadrons: SquadronView[];
    rules: Record<string, unknown>;
    asteroids?: HexCoord[];
    capture_zones?: HexCoord[];
    capture_scores?: [number, number];
    designated_targets?: string[];
    escort_target_id?: string | null;
    escort_destination?: HexCoord | null;
  }) {
    this.round_num = params.round_num;
    this.phase = params.phase;
    this.player_id = params.player_id;
    this.map_radius = params.map_radius;
    this.ships = params.ships;
    this.squadrons = params.squadrons;
    this.rules = params.rules;
    this.asteroids = params.asteroids ?? [];
    this.capture_zones = params.capture_zones ?? [];
    this.capture_scores = params.capture_scores ?? [0, 0];
    this.designated_targets = params.designated_targets ?? [];
    this.escort_target_id = params.escort_target_id ?? null;
    this.escort_destination = params.escort_destination ?? null;
  }

  myShips(): ShipView[] {
    return this.ships.filter((s) => s.owner_id === this.player_id && !s.destroyed);
  }

  enemyShips(): ShipView[] {
    return this.ships.filter((s) => s.owner_id !== this.player_id && !s.destroyed);
  }

  mySquadrons(): SquadronView[] {
    return this.squadrons.filter((sq) => sq.owner_id === this.player_id && sq.state !== "destroyed");
  }

  enemySquadrons(): SquadronView[] {
    return this.squadrons.filter((sq) => sq.owner_id !== this.player_id && sq.state !== "destroyed");
  }
}

export interface GameState {
  round_num: number;
  initiative_player: number;
  ships: Ship[];
  squadrons: FighterSquadron[];
  asteroids: Set<string>;
  capture_zones: HexCoord[];
  capture_scores: [number, number];
  designated_by_team: [Set<string>, Set<string>];
  shot_targets_by_team: [Set<string>, Set<string>];
  suppressed_ships: Set<string>;
  escort_target_id: string | null;
  escort_destination: HexCoord | null;
  escort_shield_used_this_round: boolean;
  escort_stall_rounds: number;
  events: Array<Record<string, unknown>>;
  winner: number | null;
  finished: boolean;
  finish_reason: string;
}
