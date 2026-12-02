/**
 * Smartest-first order for the short model picker. The engine's model catalog has no
 * capability tier or rank (only a per-provider `recommended` flag), so Guild keeps a small
 * explicit list of the models it ships. Unknown models follow the known full-size ones in
 * catalog order; small and fast models (mini, nano, Luna, Haiku) come last.
 *
 * Order, smartest first:
 *   GPT-6.1 Sol > GPT-6 Sol > Claude Opus > GPT-6 Astra > GPT-5.6 Sol > GPT-5.5 >
 *   Claude Sonnet > GPT-5.4 > other GPT-5.x > GPT-4.1 > (unknown models) >
 *   GPT-6 Luna > Claude Haiku > GPT-6/5.x mini > GPT-4.x mini > nano
 */
const MODEL_RANK: readonly RegExp[] = [
  /gpt-6-1-sol/,
  /gpt-6-sol/,
  /opus/,
  /gpt-6-astra/,
  /gpt-5-6-sol/,
  /gpt-5-5/,
  /sonnet/,
  /gpt-5-4/,
  /gpt-5/,
  /gpt-4-1/,
];

const LIGHT_MODEL_RANK: readonly RegExp[] = [
  /gpt-6-luna|luna/,
  /haiku/,
  /gpt-[56]\S*-mini|gpt-[56]-\S*mini/,
  /mini/,
  /nano/,
];

function normalizeModelText(value: string): string {
  return value
    .toLowerCase()
    .replace(/^.*\//, "")
    .replace(/[\s._]+/g, "-");
}

/** Lower is smarter. Unknown full-size models rank after the known ones. */
export function modelCapabilityRank(model: { value: string; label?: string }): number {
  const text = `${normalizeModelText(model.value)} ${normalizeModelText(model.label ?? "")}`;
  const light = /mini|nano|luna|haiku/.test(text);
  if (light) {
    const index = LIGHT_MODEL_RANK.findIndex((pattern) => pattern.test(text));
    return 200 + (index === -1 ? LIGHT_MODEL_RANK.length : index);
  }
  const index = MODEL_RANK.findIndex((pattern) => pattern.test(text));
  return index === -1 ? 100 : index;
}

/** Stable sort, smartest first; equal ranks keep catalog order. */
export function sortByModelCapability<T extends { value: string; label?: string }>(
  models: readonly T[],
): T[] {
  return models
    .map((model, index) => ({ model, index, rank: modelCapabilityRank(model) }))
    .toSorted((left, right) => left.rank - right.rank || left.index - right.index)
    .map(({ model }) => model);
}
