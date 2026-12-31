import type { AgentActivity } from "../team/database.ts";

export type Usage = Pick<AgentActivity, "costUsd" | "tokens">;

export const NO_USAGE: Usage = {
  costUsd: 0,
  tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
};

const amountsOf = ({ costUsd, tokens }: Usage): number[] => [
  costUsd,
  tokens.input,
  tokens.output,
  tokens.cacheRead,
  tokens.cacheCreation,
];

function includes(total: Usage, earlier: Usage): boolean {
  const amounts = amountsOf(total);
  return amountsOf(earlier).every((amount, index) => amount <= (amounts[index] ?? 0));
}

function add(one: Usage, other: Usage): Usage {
  return {
    costUsd: one.costUsd + other.costUsd,
    tokens: {
      input: one.tokens.input + other.tokens.input,
      output: one.tokens.output + other.tokens.output,
      cacheRead: one.tokens.cacheRead + other.tokens.cacheRead,
      cacheCreation: one.tokens.cacheCreation + other.tokens.cacheCreation,
    },
  };
}

export class UsageCounter {
  readonly #earlier: Usage;
  #missing: Usage | undefined;
  #sum: Usage;

  constructor(earlier: Usage) {
    this.#earlier = earlier;
    this.#sum = earlier;
  }

  get sum(): Usage {
    return this.#sum;
  }

  readProcessTotal(total: Usage): void {
    if (amountsOf(total).every((amount) => amount === 0)) {
      return;
    }
    this.#missing ??= includes(total, this.#earlier) ? NO_USAGE : this.#earlier;
    this.#sum = add(this.#missing, total);
  }
}
