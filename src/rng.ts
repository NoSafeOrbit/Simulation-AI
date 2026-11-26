/**
 * Deterministic seeded PRNG (Mulberry32) for reproducible simulations.
 */
export class SeededRandom {
  private state: number;

  constructor(seed?: number | null) {
    const s = seed == null ? Date.now() : Math.trunc(seed);
    this.state = s >>> 0;
  }

  /** Returns a float in [0, 1). */
  random(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Returns an integer in [a, b] inclusive. */
  randint(a: number, b: number): number {
    return a + Math.floor(this.random() * (b - a + 1));
  }

  /** Returns a random element from a non-empty array. */
  choice<T>(arr: readonly T[]): T {
    if (arr.length === 0) {
      throw new Error("Cannot choose from an empty array");
    }
    return arr[Math.floor(this.random() * arr.length)];
  }
}
