import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { aliases, gameStore } from './helpers/game-store.mjs';
import { moduleUrl, dataUrl } from './helpers/load-ts-module.mjs';

const draftAliases = new Map(aliases);
draftAliases.set(new URL('../src/shared/db/orm.js', import.meta.url).href, dataUrl('export const orm = { get em() { return globalThis.draftEm; } };'));
draftAliases.set(new URL('../src/Entities/RealTeamLeagueParticipation/realTeamLeagueParticipation.service.js', import.meta.url).href,
  dataUrl('export async function getTeamIdsByLeague() { return [1]; }'));
const domain = await import(moduleUrl(new URL('../src/shared/domain/draft.ts', import.meta.url), draftAliases));
const draft = await import(moduleUrl(new URL('../src/shared/services/draft.service.ts', import.meta.url), draftAliases));
const { startTournament } = await import(moduleUrl(new URL('../src/shared/services/tournamentStart.service.ts', import.meta.url), draftAliases));
const { assertRegistrationOpen } = await import(moduleUrl(new URL('../src/shared/services/tournamentManagement.service.ts', import.meta.url), draftAliases));
const actor = id => ({ id, type: 'USER' });
const id = v => v?.id ?? v;

test('serpentine order goes 1-2-3, 3-2-1 and gives everybody eleven turns', () => {
  const sequence = domain.serpentineSequence([7, 8, 9]);
  assert.deepEqual(sequence.slice(0, 9), [7, 8, 9, 9, 8, 7, 7, 8, 9]);
  assert.equal(sequence.length, 33);
  for (const p of [7, 8, 9]) assert.equal(sequence.filter(x => x === p).length, 11);
});

test('skipped turns are recovered after the serpentine; an expired recovery turn ends that recovery', () => {
  const order = [1, 2];
  const records = domain.serpentineSequence(order).map(participantId => ({ participantId, skipped: participantId === 2, phase: 'serpentine' }));
  assert.deepEqual(domain.currentDraftTurn(order, records), { participantId: 2, pickNumber: 23, phase: 'recovery', round: 12 });
  records.push({ participantId: 2, skipped: false, phase: 'recovery' }, { participantId: 2, skipped: true, phase: 'recovery' });
  assert.equal(domain.currentDraftTurn(order, records), null);
  assert.equal(domain.missingAfterDraft(order, records).get(2), 10);
  assert.equal(domain.currentDraftTurn(order, records.slice(0, 22), new Set([2])), null, 'retired participants get no recovery');
});

test('best formation minimizes players out of position; middle price pool skips both extremes', () => {
  const players = [...Array(1)].map((_, i) => ({ id: 1 + i, position: 'goalkeeper' }))
    .concat([...Array(3)].map((_, i) => ({ id: 10 + i, position: 'defender' })), [...Array(4)].map((_, i) => ({ id: 20 + i, position: 'midfielder' })),
      [...Array(3)].map((_, i) => ({ id: 30 + i, position: 'forward' })));
  const best = domain.bestFormation(players);
  assert.equal(best.formation, '3-4-3'); assert.equal(best.outOfPosition, 0); assert.equal(best.slots.at(-1), 1);
  const pool = domain.middlePricePool([...Array(9)].map((_, i) => i + 1), x => x, 2);
  assert.deepEqual(pool, [4, 5, 6]);
  const needs = domain.formationNeeds(['goalkeeper', 'forward']).find(row => row.formation === '4-4-2');
  assert.deepEqual(needs.missing, { forward: 1, midfielder: 4, defender: 4, goalkeeper: 0 });
});

function draftLobby() {
  const db = gameStore();
  globalThis.draftEm = db.em;
  db.em.persist = () => {};
  db.em.count = async (cls, query) => (await db.em.find(cls, query)).length;
  db.em.nativeUpdate = async (cls, query, changes) => { const rows = await db.em.find(cls, query); for (const row of rows) Object.assign(row, changes); return rows.length; };
  Object.assign(db.tournament, { creatorUserId: 1, initialDrawState: 'waiting', status: 'active', mode: 'draft', creationDate: new Date(), clauseEnableDate: new Date(Date.now() + 14 * 86_400_000) });
  for (const name of ['ParticipantSquad', 'MatchdayMarket', 'DependantPlayer', 'RealPlayer', 'RealPlayerLeagueValue']) db.tables.get(name).splice(0);
  db.date.matchdayNumber = 1; db.date.status = 'scheduled'; db.date.season = '2026';
  let n = 0;
  for (const [position, count] of Object.entries({ forward: 18, midfielder: 28, defender: 28, goalkeeper: 16 })) {
    for (let i = 0; i < count; i++) {
      const player = db.add('RealPlayer', { id: 1000 + ++n, active: true, position, realTeam: 1 });
      db.add('RealPlayerLeagueValue', { realPlayer: player, league: db.league, translatedValue: 1e6 + n * 1e4 });
    }
  }
  const requests = [];
  const connect = async userId => {
    const req = new EventEmitter();
    const res = { chunks: [], status() { return this; }, set() { return this; }, flushHeaders() {}, write(chunk) { this.chunks.push(chunk); } };
    await draft.openDraftStream(req, res, 1, actor(userId));
    requests.push(req);
    return { req, res };
  };
  db.closeAll = () => { for (const req of requests) req.emit('close'); };
  return { db, connect };
}
const squadOf = (db, participantId) => db.tables.get('ParticipantSquad').find(s => id(s.participant) === participantId && !s.releaseDate);
const owned = squad => [...squad.startingRealPlayersIds, ...squad.substitutesRealPlayersIds].filter(Boolean);

test('a draft starts only when everyone in the room is ready and online, and then admits nobody', async () => {
  const { db, connect } = draftLobby();
  try {
    await connect(1); await connect(2);
    await assert.rejects(draft.setReady(db.em, 1, actor(3), true), /Abrí la sala/);
    await connect(3);
    for (const user of [1, 2]) await draft.setReady(db.em, 1, actor(user), true);
    await assert.rejects(startTournament(db.em, 1, actor(1)), /Listo/);
    await draft.setReady(db.em, 1, actor(3), true);
    await assert.rejects(startTournament(db.em, 1, actor(2)), /creador/);
    const result = await startTournament(db.em, 1, actor(1));
    assert.equal(result.draft, true);
    assert.equal(db.tournament.initialDrawState, 'drafting');
    assert.deepEqual([...db.tournament.draftOrder].sort(), [1, 2, 3]);
    assert.ok(db.members.every(p => owned(squadOf(db, p.id)).length === 0));
    await assert.rejects(assertRegistrationOpen(db.em, db.tournament), /draft/);
  } finally { db.closeAll(); }
});

test('turn order, exclusivity, recovery and automatic middle-price completion produce eleven per participant', async () => {
  const { db, connect } = draftLobby();
  try {
    for (const user of [1, 2, 3]) { await connect(user); await draft.setReady(db.em, 1, actor(user), true); }
    await startTournament(db.em, 1, actor(1));
    const order = db.tournament.draftOrder;
    const free = () => db.tables.get('RealPlayer').map(p => p.id).filter(pid => !db.members.some(m => owned(squadOf(db, m.id)).includes(pid)));
    // Out of turn and already-taken players are rejected.
    const notTurn = order.find(p => p !== order[0]);
    await assert.rejects(draft.makePick(db.em, 1, actor(notTurn), free()[0]), /No es tu turno/);
    const first = free()[0];
    await draft.makePick(db.em, 1, actor(order[0]), first);
    await assert.rejects(draft.makePick(db.em, 1, actor(order[1]), first), /ya fue elegido/);
    // Participant order[2] never picks: every one of their turns expires.
    for (let guard = 0; guard < 200 && db.tournament.initialDrawState === 'drafting'; guard++) {
      const state = await draft.draftState(db.em, 1);
      if (state.turn.participantId === order[2]) { db.tournament.draftPickDeadline = new Date(Date.now() - 1); await draft.expireDraftTurn(1); }
      else await draft.makePick(db.em, 1, actor(state.turn.participantId), free()[0]);
    }
    assert.equal(db.tournament.initialDrawState, 'completed');
    for (const member of db.members) {
      const squad = squadOf(db, member.id);
      assert.equal(owned(squad).length, 11);
      assert.ok(['4-4-2', '4-3-3', '3-4-3', '5-4-1'].includes(squad.formation));
      assert.ok(member.playingSince instanceof Date);
    }
    const autos = db.tables.get('DraftPick').filter(p => p.phase === 'auto');
    assert.equal(autos.length, 11);
    assert.ok(autos.every(p => id(p.participant) === order[2]));
    const all = new Set(db.members.flatMap(m => owned(squadOf(db, m.id))));
    assert.equal(all.size, 33, 'no player owned twice');
    assert.equal(db.tables.get('MatchdayMarket').flatMap(m => m.dependantPlayerIds).length, 9);
    assert.ok(db.tournament.clauseEnableDate.getTime() > Date.now() + 13 * 86_400_000);
  } finally { db.closeAll(); }
});

test('disconnecting in the lobby drops "Listo", but never cancels anything during the draft', async () => {
  const { db, connect } = draftLobby();
  try {
    const one = await connect(1); await draft.setReady(db.em, 1, actor(1), true);
    one.req.emit('close'); await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(db.members[0].readyAt, null);
    await connect(1);
    for (const user of [1, 2, 3]) { if (user > 1) await connect(user); await draft.setReady(db.em, 1, actor(user), true); }
    await startTournament(db.em, 1, actor(1));
    db.closeAll(); await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(db.tournament.initialDrawState, 'drafting');
    const state = await draft.draftState(db.em, 1);
    assert.ok(state.turn, 'the turn order is kept for reconnection');
  } finally { db.closeAll(); }
});

const commands = await import(moduleUrl(new URL('../src/shared/services/gameCommands.service.ts', import.meta.url), draftAliases));

test('during the draft no economic operation can turn free picks into money', async () => {
  const { db, connect } = draftLobby();
  try {
    for (const user of [1, 2, 3]) { await connect(user); await draft.setReady(db.em, 1, actor(user), true); }
    await startTournament(db.em, 1, actor(1));
    const first = db.tournament.draftOrder[0];
    const player = db.tables.get('RealPlayer')[0].id;
    await draft.makePick(db.em, 1, actor(first), player);
    await assert.rejects(commands.quickSell(db.em, first, player, actor(first)), /termine el draft/);
    const before = db.members.find(m => m.id === first).bankBudget;
    assert.equal(before, 20e6);
  } finally { db.closeAll(); }
});

test('the creator can retire mid-draft: the organization passes on and their pending turn expires at once', async () => {
  const { db, connect } = draftLobby();
  try {
    for (const user of [1, 2, 3]) { await connect(user); await draft.setReady(db.em, 1, actor(user), true); }
    await startTournament(db.em, 1, actor(1));
    // Make participant 1 (the creator) hold the current turn.
    db.tournament.draftOrder = [1, 2, 3];
    await commands.retireParticipant(db.em, 1, 1, actor(1));
    assert.ok(db.members[0].retiredAt instanceof Date);
    assert.equal(db.tournament.creatorUserId, 2);
    assert.ok(db.tournament.draftPickDeadline.getTime() <= Date.now());
    await draft.expireDraftTurn(1);
    const state = await draft.draftState(db.em, 1);
    assert.equal(state.turn.participantId, 2, 'the retired creator’s turns are skipped');
  } finally { db.closeAll(); }
});
