export type ProvenanceStatus = "approved" | "for_testing" | "draft_proposal" | "open_question";

export interface RuleProvenance {
  key: string;
  section: string;
  title: string;
  status: ProvenanceStatus;
  note: string;
  options: string[];
}

export const RULE_PROVENANCE_CATALOG: RuleProvenance[] = [
  {
    key: "hex_flower_mode",
    section: "",
    title: "Направленная тяга от курса корабля и красная зона форсажа",
    status: "for_testing",
    note:
      "Утверждено: сначала корабль поворачивает нос (в пределах манёвренности бесплатно или за 2 эн./грань), " +
      "затем тяга сдвигает маркер на неподвижном гекс-цветке только в направлениях Н, НП или НЛ от нового курса. " +
      "Переход внутри красной зоны без выхода в синюю не требует повторной оплаты форсажа.",
    options: ["forward_arc_3_dirs", "all_6_neighbors"],
  },
  {
    key: "initiative_mode",
    section: "",
    title: "Порядок инициативы и фаза 2 «Распределение» (РЭБ, запуск/возврат звеньев)",
    status: "for_testing",
    note:
      "Утверждено: 1-й раунд начинает Игрок 1, затем инициатива чередуется каждый раунд без броска. " +
      "Между движением и боем выполняется фаза 2 «Распределение» (РЭБ, запуск и возврат истребителей).",
    options: ["alternate_each_round", "fixed_p1_starts"],
  },
  {
    key: "ew_announcement_mode",
    section: "",
    title: "Порядок объявления РЭБ и особых свойств в фазе 2 «Распределение»",
    status: "for_testing",
    note:
      "Фаза 2 «Распределение» зафиксирована между движением и боем, но порядок объявления (вслепую или по очереди) можно тестировать.",
    options: ["simultaneous_blind", "alternating_initiative"],
  },
  {
    key: "ew_cost_mode",
    section: "",
    title: "Стоимость уровней РЭБ",
    status: "for_testing",
    note:
      "Удорожание РЭБ для борьбы с пассивной тактикой «турели на скорости 1»: " +
      "ступенчатая схема (1/2/2/3 для Эсминцев, 1/2/3 для остальных), по 2 энергии за уровень, " +
      "или базовый вариант (1/1/2/2 и 1/1/2).",
    options: ["gradual_1_2_2_3", "flat_2_per_level", "standard_1_1_2_2"],
  },
  {
    key: "hit_difficulty_cap",
    section: "",
    title: "Верхний предел сложности попадания (8)",
    status: "for_testing",
    note:
      "Утверждено для теста: потолок сложности 8; 10 всегда попадание, 1 всегда промах, недобор 1–2 — половина урона.",
    options: ["8", "none"],
  },
  {
    key: "weapon_multishot_mode",
    section: "",
    title: "Несколько выстрелов из одного орудия за раунд",
    status: "for_testing",
    note: "Оставлено для теста по карточкам (автопушка до 3 выстрелов, крупный калибр 1).",
    options: ["test_card_limits", "single_shot_only"],
  },
  {
    key: "fighter_rules_mode",
    section: "",
    title: "Истребители: РЭБ 4, возврат с дистанции ≤1 и ремонт 2 хода",
    status: "for_testing",
    note:
      "Звенья: РЭБ 4, 3 истребителя по 2 ХП, скорость 2, дальность 1, разброс 3, урон 2×N, макс. 1 сбитый за удар. " +
      "Возврат бесплатный в фазе 2 «Распределение» с гекса на расстоянии ≤1 от носителя; ремонт 2 хода. Цена запуска пока на тесте.",
    options: ["launch_free_max_3_active", "launch_free_max_2_active", "launch_cost_1_max_3_active"],
  },
  {
    key: "module_damage_table_mode",
    section: "",
    title: "Таблица повреждений модулей (Повреждён ≤50% ХП / Отключён 0 ХП)",
    status: "for_testing",
    note:
      "Двигатель: -1 ОТ / ОТ 0 и манёвренность 0. Сенсоры: +1 / +2 порога. РЭБ: -1 / -2 РЭБ. " +
      "Орудия: +1 к разбросу / перегрузка (макс. 1 выстрел за раунд и +1 энергии за выстрел). " +
      "Реактор: -2 энергии / отключение корабля (или -4 энергии).",
    options: ["two_stage_table", "disabled_only", "off"],
  },
  {
    key: "reactor_zero_rule",
    section: "",
    title: "Эффект уничтожения реактора (0 ХП)",
    status: "for_testing",
    note:
      "По ответу автора: при 0 ХП реактора корабль отключается (выбывает). Альтернатива из таблицы (-4 энергии) оставлена для сравнения.",
    options: ["disable_ship", "minus_4_energy"],
  },
  {
    key: "boundary_and_stacking_mode",
    section: "",
    title: "Границы поля (4×скорость урона) и до 2 кораблей в одном гексе",
    status: "for_testing",
    note:
      "Утверждено автором: в одном гексе могут стоять до 2 кораблей. Вылет за край поля — " +
      "столкновение: 4×скорость урона (в броню носа и корпус), скорость обнуляется и корабль остаётся на краю.",
    options: ["border_damage_4x_speed", "clamp_only_no_damage"],
  },
  {
    key: "asteroids_mode",
    section: "",
    title: "Астероиды на карте (препятствия и укрытия)",
    status: "for_testing",
    note:
      "Занимают 1 гекс, появляются не ближе 3 гексов друг от друга (≥2 свободных гекса между ними) и не на старте кораблей. " +
      "Шанс появления в коридоре между флотами заметно выше, чем на краях поля. " +
      "Блокируют стрельбу (1 выстрел уничтожает астероид). Столкновение наносит 2×скорость урона в случайную броню.",
    options: ["enabled", "off"],
  },
  {
    key: "capture_zones_mode",
    section: "",
    title: "Режим с захватом 3 зон на диагонали",
    status: "for_testing",
    note:
      "3 гексагональные соты радиусом 1 (центр и два фланга по диагонали между игроками). " +
      "После фазы боя начисляются очки контроля (до 3 ПО за раунд), победа по достижению цели ПО или по уничтожению флота.",
    options: ["capture_zones", "off"],
  },
  {
    key: "capture_scoring_mode",
    section: "",
    title: "Подсчёт очков в оспариваемой зоне",
    status: "for_testing",
    note:
      "Вариант автора: если в зоне есть оба игрока — оба получают по 1 ПО. " +
      "Альтернатива: при присутствии врага зона оспаривается и 0 ПО обоим (очко даётся только за единоличный контроль).",
    options: ["both_score", "exclusive_uncontested"],
  },
  {
    key: "sniper_faction_traits_mode",
    section: "",
    title: "Черты дальнего флота: Оптическая стабилизация и Целеуказание",
    status: "for_testing",
    note:
      "Оптическая стабилизация: при затрате ≤1 ОТ в фазе движения стрельба на 5+ гексов получает -1 к сложности. " +
      "Целеуказание: попадание эсминца «Маяк» даёт союзникам -1 к сложности стрельбы по этой цели до конца раунда.",
    options: ["enabled", "off"],
  },
  {
    key: "faction_traits_mode",
    section: "",
    title: "Черты остальных фракций (Авангард, Бастион, Призраки, Улей, Корсары)",
    status: "for_testing",
    note:
      "Авангард: дешёвый форсаж/доворот + залп в упор (1–2 гекса). " +
      "Бастион: +1 поглощения переборок на первые 2 попадания в раунд без форсажа + фокус осадной батареи после попадания. " +
      "Призраки: бесплатный 1-й уровень РЭБ + подавление наведения и -2 энергии ионами. " +
      "Улей: ускоренный ремонт звеньев (1 ход) + помехи роя по кораблям в упор. " +
      "Корсары: +1 поворот на скорости ≥3 + усиленный бортовой залп.",
    options: ["enabled", "off"],
  },
  {
    key: "escort_mode",
    section: "",
    title: "Режим «Сопровождение цели» (3 на 3: 12 оч. + цель против 12 оч.)",
    status: "for_testing",
    note:
      "Игрок 1 (защита, 3 корабля) ведёт цель со скоростью 1 от (-5,0) к старту противника (6,0). " +
      "Игрок 2 (атака, 3 корабля) должен уничтожить цель. Охрана в ≤1 гексе даёт +1 РЭБ (зонтик), " +
      "может 1 раз за раунд прикрыть цель («Живой щит») или потратить 4 энергии на рывок цели на 2 гекса. " +
      "Модули цели: РЭБ и Двигатель. Досрочная победа защиты при выведении всех кораблей атаки.",
    options: ["off", "escort"],
  },
];

export interface RulesConfigData {
  map_radius: number;
  initial_distance: number;
  max_rounds: number;
  max_ships_per_hex: number;
  boundary_and_stacking_mode: string;
  asteroids_mode: string;
  asteroid_count: number;
  capture_zones_mode: string;
  capture_scoring_mode: string;
  capture_target_vp: number;
  initiative_mode: string;
  first_round_starter: number;
  ew_announcement_mode: string;
  ew_cost_mode: string;
  hex_flower_mode: string;
  stay_in_red_zone_free: boolean;
  hit_difficulty_cap: number;
  high_speed_threshold: number;
  high_speed_evasion_bonus: number;
  weapon_multishot_mode: string;
  fighter_rules_mode: string;
  fighter_launch_cost: number;
  fighter_max_active_squadrons: number;
  fighter_return_cost: number;
  fighter_repair_turns: number;
  fighter_ew: number;
  module_damage_table_mode: string;
  reactor_zero_rule: string;
  normal_damage_through_modules: boolean;
  sniper_faction_traits_mode: string;
  faction_traits_mode: string;
  escort_mode: string;
}

export class RulesConfig implements RulesConfigData {
  map_radius = 12;
  initial_distance = 11;
  max_rounds = 12;
  max_ships_per_hex = 2;
  boundary_and_stacking_mode = "border_damage_4x_speed";
  asteroids_mode = "enabled";
  asteroid_count = 14;
  capture_zones_mode = "capture_zones";
  capture_scoring_mode = "both_score";
  capture_target_vp = 12;

  initiative_mode = "alternate_each_round";
  first_round_starter = 0;
  ew_announcement_mode = "simultaneous_blind";
  ew_cost_mode = "gradual_1_2_2_3";

  hex_flower_mode = "forward_arc_3_dirs";
  stay_in_red_zone_free = true;

  hit_difficulty_cap = 8;
  high_speed_threshold = 3;
  high_speed_evasion_bonus = 1;

  weapon_multishot_mode = "test_card_limits";

  fighter_rules_mode = "launch_free_max_3_active";
  fighter_launch_cost = 0;
  fighter_max_active_squadrons = 3;
  fighter_return_cost = 0;
  fighter_repair_turns = 2;
  fighter_ew = 4;

  module_damage_table_mode = "two_stage_table";
  reactor_zero_rule = "disable_ship";
  normal_damage_through_modules = true;
  sniper_faction_traits_mode = "enabled";
  faction_traits_mode = "enabled";
  escort_mode = "off";

  constructor(partial?: Partial<RulesConfigData>) {
    if (partial) {
      Object.assign(this, partial);
    }
  }

  toDict(): RulesConfigData {
    return {
      map_radius: this.map_radius,
      initial_distance: this.initial_distance,
      max_rounds: this.max_rounds,
      max_ships_per_hex: this.max_ships_per_hex,
      boundary_and_stacking_mode: this.boundary_and_stacking_mode,
      asteroids_mode: this.asteroids_mode,
      asteroid_count: this.asteroid_count,
      capture_zones_mode: this.capture_zones_mode,
      capture_scoring_mode: this.capture_scoring_mode,
      capture_target_vp: this.capture_target_vp,
      initiative_mode: this.initiative_mode,
      first_round_starter: this.first_round_starter,
      ew_announcement_mode: this.ew_announcement_mode,
      ew_cost_mode: this.ew_cost_mode,
      hex_flower_mode: this.hex_flower_mode,
      stay_in_red_zone_free: this.stay_in_red_zone_free,
      hit_difficulty_cap: this.hit_difficulty_cap,
      high_speed_threshold: this.high_speed_threshold,
      high_speed_evasion_bonus: this.high_speed_evasion_bonus,
      weapon_multishot_mode: this.weapon_multishot_mode,
      fighter_rules_mode: this.fighter_rules_mode,
      fighter_launch_cost: this.fighter_launch_cost,
      fighter_max_active_squadrons: this.fighter_max_active_squadrons,
      fighter_return_cost: this.fighter_return_cost,
      fighter_repair_turns: this.fighter_repair_turns,
      fighter_ew: this.fighter_ew,
      module_damage_table_mode: this.module_damage_table_mode,
      reactor_zero_rule: this.reactor_zero_rule,
      normal_damage_through_modules: this.normal_damage_through_modules,
      sniper_faction_traits_mode: this.sniper_faction_traits_mode,
      faction_traits_mode: this.faction_traits_mode,
      escort_mode: this.escort_mode,
    };
  }

  static fromDict(data?: Record<string, unknown> | null): RulesConfig {
    const cfg = new RulesConfig();
    if (!data || typeof data !== "object") {
      return cfg;
    }
    const validKeys = new Set(Object.keys(cfg.toDict()));
    const filtered: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (validKeys.has(k) && v !== undefined) {
        filtered[k] = v;
      }
    }
    Object.assign(cfg, filtered);

    if ("fighter_rules_mode" in filtered) {
      if (cfg.fighter_rules_mode === "launch_free_max_3_active") {
        if (!("fighter_launch_cost" in filtered)) cfg.fighter_launch_cost = 0;
        if (!("fighter_max_active_squadrons" in filtered)) cfg.fighter_max_active_squadrons = 3;
      } else if (cfg.fighter_rules_mode === "launch_free_max_2_active") {
        if (!("fighter_launch_cost" in filtered)) cfg.fighter_launch_cost = 0;
        if (!("fighter_max_active_squadrons" in filtered)) cfg.fighter_max_active_squadrons = 2;
      } else if (cfg.fighter_rules_mode === "launch_cost_1_max_3_active") {
        if (!("fighter_launch_cost" in filtered)) cfg.fighter_launch_cost = 1;
        if (!("fighter_max_active_squadrons" in filtered)) cfg.fighter_max_active_squadrons = 3;
      }
    }
    return cfg;
  }
}
