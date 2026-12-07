import { expectedPositions, type Position } from './lineup-history.js';

export const DRAFT_SQUAD_SIZE = 11;
export const DRAFT_TURN_MS = 90_000;
export const DRAFT_FORMATIONS = ['4-4-2', '4-3-3', '3-4-3', '5-4-1'] as const;

export interface DraftPickRecord { participantId: number; skipped: boolean; phase: 'serpentine' | 'recovery' | 'auto' }
export interface DraftTurn { participantId: number; pickNumber: number; phase: 'serpentine' | 'recovery'; round: number }

/** 1-2-3, 3-2-1, 1-2-3… : each participant gets exactly eleven serpentine turns. */
export function serpentineSequence(order: number[], rounds = DRAFT_SQUAD_SIZE): number[] {
  const sequence: number[] = [];
  for (let round = 0; round < rounds; round++) sequence.push(...(round % 2 === 0 ? order : [...order].reverse()));
  return sequence;
}

/** Random draft order, drawn once. */
export function drawDraftOrder(participantIds: number[], random: () => number = Math.random): number[] {
  const order = [...participantIds].sort((a, b) => a - b);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/**
 * Whose turn it is, derived only from the order and the turns already consumed (one record per turn).
 * Serpentine first; then a recovery phase in draft order where each participant with missing players picks
 * them one turn at a time. An expired recovery turn ends that participant's recovery (completed automatically
 * at the end). Retired participants never get a turn. Null = the draft is ready to finish.
 */
export function currentDraftTurn(order: number[], picks: DraftPickRecord[], retired: Set<number> = new Set()): DraftTurn | null {
  const serpentine = serpentineSequence(order);
  const consumed = picks.length;
  if (consumed < serpentine.length) {
    return { participantId: serpentine[consumed], pickNumber: consumed + 1, phase: 'serpentine', round: Math.floor(consumed / order.length) + 1 };
  }
  const chosen = new Map<number, number>();
  for (const pick of picks.slice(0, serpentine.length)) if (!pick.skipped) chosen.set(pick.participantId, (chosen.get(pick.participantId) ?? 0) + 1);
  const recovery = picks.slice(serpentine.length);
  for (const participantId of order) {
    if (retired.has(participantId)) continue;
    const missing = DRAFT_SQUAD_SIZE - (chosen.get(participantId) ?? 0);
    if (missing <= 0) continue;
    const own = recovery.filter(pick => pick.participantId === participantId);
    if (own.some(pick => pick.skipped)) continue;
    if (own.length < missing) return { participantId, pickNumber: consumed + 1, phase: 'recovery', round: DRAFT_SQUAD_SIZE + 1 };
  }
  return null;
}

/** Players each participant still lacks after every turn was consumed (filled automatically at the end). */
export function missingAfterDraft(order: number[], picks: DraftPickRecord[], retired: Set<number> = new Set()): Map<number, number> {
  const chosen = new Map<number, number>();
  for (const pick of picks) if (!pick.skipped) chosen.set(pick.participantId, (chosen.get(pick.participantId) ?? 0) + 1);
  return new Map(order.filter(id => !retired.has(id)).map(id => [id, Math.max(0, DRAFT_SQUAD_SIZE - (chosen.get(id) ?? 0))]));
}

/**
 * "Cotización media": middle third of the free players' prices (neither the cheapest nor the most expensive).
 * Falls back to every free player when the middle third cannot cover the need.
 */
export function middlePricePool<T>(players: T[], price: (player: T) => number, needed: number): T[] {
  const sorted = [...players].sort((a, b) => price(a) - price(b));
  const third = Math.floor(sorted.length / 3);
  const middle = sorted.slice(third, sorted.length - third);
  return middle.length >= needed ? middle : sorted;
}

/** Formation with the fewest players out of position, and the eleven arranged into its slots (forwards first). */
export function bestFormation(players: Array<{ id: number; position: Position | string }>) {
  let best: { formation: string; slots: number[]; outOfPosition: number } | null = null;
  for (const formation of DRAFT_FORMATIONS) {
    const expected = expectedPositions(formation);
    const pool = [...players];
    const slots: Array<number | null> = expected.map(position => {
      const index = pool.findIndex(player => player.position === position);
      return index >= 0 ? pool.splice(index, 1)[0].id : null;
    });
    const outOfPosition = slots.filter(slot => slot === null).length;
    const filled = slots.map(slot => slot ?? pool.shift()?.id ?? 0);
    if (!best || outOfPosition < best.outOfPosition) best = { formation, slots: filled, outOfPosition };
  }
  return best!;
}

/** Per formation: how many players of each position are still missing (for the "formaciones posibles" panel). */
export function formationNeeds(positions: Array<Position | string>) {
  const have: Record<string, number> = {};
  for (const position of positions) have[position] = (have[position] ?? 0) + 1;
  return DRAFT_FORMATIONS.map(formation => {
    const need: Record<string, number> = {};
    for (const position of expectedPositions(formation)) need[position] = (need[position] ?? 0) + 1;
    const missing = Object.fromEntries(Object.entries(need).map(([position, count]) => [position, Math.max(0, count - (have[position] ?? 0))]));
    const outOfPosition = Object.values(missing).reduce((sum, value) => sum + value, 0) - Math.max(0, DRAFT_SQUAD_SIZE - positions.length);
    return { formation, missing, outOfPosition: Math.max(0, outOfPosition) };
  });
}
