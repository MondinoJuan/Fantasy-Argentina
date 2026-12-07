import test from 'node:test';
import assert from 'node:assert/strict';
import { moduleUrl, dataUrl } from './helpers/load-ts-module.mjs';

const angular = dataUrl(`export const Component = () => value => value; export const Directive = Component;
export const Input = () => () => {}; export const Output = Input; export const HostListener = Input;
export class EventEmitter { calls = 0; emit() { this.calls++; } }`);
const aliases = new Map([['@angular/core', angular], ['@angular/common', dataUrl('export class CommonModule {}')],
  ['@angular/forms', dataUrl('export class FormsModule {}')], ['rxjs', dataUrl('export function forkJoin() {} export function of() {}')],
  ['rxjs/operators', dataUrl('export function switchMap() {} export function map() {} export function catchError() {}')]]);
const base = new URL('../../Frontend/Fantasy-Argentina/src/app/components/', import.meta.url);
aliases.set('@angular/cdk/accordion', dataUrl('export class CdkAccordionModule {}'));
aliases.set(new URL('../servicios/api.service', base).href, dataUrl('export class ApiService {}'));
const dialogUrl = moduleUrl(new URL('accessible-dialog.directive.ts', base), aliases);
aliases.set(new URL('accessible-dialog.directive', base).href, dialogUrl);
const { AccessibleDialogDirective } = await import(dialogUrl);
const { RealPlayerMarketCardComponent } = await import(moduleUrl(new URL('real-player-market-card/real-player-market-card.component.ts', base), aliases));
aliases.set(new URL('football-pitch/football-pitch.component', base).href, dataUrl('export class FootballPitchComponent {} export const FORMATION_LAYOUTS = {};'));
aliases.set(new URL('real-player-market-card/real-player-market-card.component', base).href, dataUrl('export class RealPlayerMarketCardComponent {}'));
const rivalsUrl = moduleUrl(new URL('rivals-real-player-list/rivals-real-player-list.component.ts', base), aliases);
const { RivalsRealPlayerListComponent } = await import(rivalsUrl);
aliases.set(new URL('rivals-real-player-list/rivals-real-player-list.component', base).href, rivalsUrl);
aliases.set(new URL('draft-room/draft-room.component', base).href, dataUrl('export class DraftRoomComponent {}'));
const { InsideTournamentComponent } = await import(moduleUrl(new URL('../pages/inside-tournament/inside-tournament.component.ts', base), aliases));

test('dialog focuses controls, traps Tab, handles Escape and restores the trigger', () => {
  const control = () => ({ isConnected: true, getClientRects: () => [1], focus() { document.activeElement = this; } });
  const trigger = control(), first = control(), last = control();
  globalThis.document = { activeElement: trigger };
  const root = { querySelectorAll: () => [first, last], focus() { document.activeElement = this; } };
  const dialog = new AccessibleDialogDirective({ nativeElement: root });
  dialog.ngAfterViewInit(); assert.equal(document.activeElement, first);
  const key = (key, shiftKey = false) => ({ key, shiftKey, preventDefault() {}, stopPropagation() {} });
  dialog.keydown(key('Tab', true)); assert.equal(document.activeElement, last);
  dialog.keydown(key('Tab')); assert.equal(document.activeElement, first);
  dialog.keydown(key('Escape')); assert.equal(dialog.dialogEscape.calls, 1);
  dialog.ngOnDestroy(); assert.equal(document.activeElement, trigger);
});

test('cancel bid sends DELETE once, waits for success and emits a balance refresh', () => {
  let result, calls = 0;
  const view = new RealPlayerMarketCardComponent({ removeBid(id) { assert.equal(id, 8); calls++; return { subscribe(observer) { result = observer; } }; } });
  view.existingBidForSelectedPlayer = { id: 8 }; view.showBidModal = true;
  view.cancelBid(); view.cancelBid();
  assert.equal(calls, 1); assert.equal(view.showBidModal, true);
  result.next();
  assert.equal(view.showBidModal, false); assert.equal(view.bidSaved.calls, 1);
});

test('cancel bid errors preserve the dialog and offer for retry', () => {
  const view = new RealPlayerMarketCardComponent({ removeBid() { return { subscribe(observer) { observer.error({ error: { message: 'Mercado cerrado' } }); } }; } });
  view.existingBidForSelectedPlayer = { id: 8 }; view.showBidModal = true;
  view.cancelBid();
  assert.equal(view.bidError, 'Mercado cerrado'); assert.equal(view.isSubmitting, false);
  assert.equal(view.showBidModal, true); assert.equal(view.existingBidForSelectedPlayer.id, 8);
});

test('lobby start controls enforce creator identity, avoid duplicate submissions and refresh assigned squads', () => {
  globalThis.localStorage = { getItem: () => '1' };
  let calls = 0, response, loaded = 0;
  const invalidated = [];
  const view = new InsideTournamentComponent({ startTournament(id) { assert.equal(id, 7); calls++; return { subscribe(observer) { response = observer; } }; } },
    { invalidateByPrefix: key => invalidated.push(key) }, {}, {});
  view.tournament = { creatorUserId: 2, initialDrawState: 'waiting' }; view.tournamentId = 7;
  view.startTournament(); assert.equal(calls, 0);
  view.selectSection('market'); assert.equal(view.activeSection, 'home');
  view.tournament.creatorUserId = 1;
  view.loadTournamentPage = () => loaded++;
  view.startTournament(); view.startTournament();
  assert.equal(calls, 1); assert.equal(view.isStartingTournament, true);
  response.next();
  assert.equal(view.isStartingTournament, false); assert.equal(loaded, 1);
  assert.ok(invalidated.includes('participant-squads')); assert.ok(invalidated.includes('matchday-markets'));
});

test('refreshing the lobby invalidates empty squad/market caches after another member starts it', () => {
  const invalidated = [];
  const view = new InsideTournamentComponent({}, { invalidateByPrefix: key => invalidated.push(key) }, {}, {});
  view.isLoading = false; let loaded = 0; view.loadTournamentPage = () => loaded++;
  view.refreshLobby();
  assert.equal(loaded, 1);
  assert.ok(invalidated.includes('participant-squads')); assert.ok(invalidated.includes('matchday-markets'));
});

test('a missing quote stays unknown and disables saving a bid', () => {
  const view = new RealPlayerMarketCardComponent({});
  assert.equal(view.resolveTranslatedValue(4, 1), null);
  view.bidDeadline = Date.now() + 3_600_000;
  view.player = { realPlayerId: 4, translatedValue: null }; view.participantId = 1; view.bidAmount = 100;
  assert.equal(view.isBidInvalid(), true);
  view.submitBid();
  assert.match(view.bidError, /cotización/);
});

test('tournament shows the date of its published market and only keeps expired cards for offers that can be cancelled', () => {
  const view = new InsideTournamentComponent({}, {}, {}, {});
  const now = Date.now();
  const old = { id: 1, matchdayNumber: 1, startDate: new Date(now - 86_400_000), autoUpdateAt: new Date(now - 3_600_000) };
  const current = { id: 9, matchdayNumber: 9, startDate: new Date(now + 3_600_000), autoUpdateAt: null };
  const unpublished = { id: 2, matchdayNumber: 2, startDate: new Date(now), autoUpdateAt: new Date(now + 6 * 3_600_000) };
  view.participant = { id: 1 };
  view.matchdaysForTournament = [old, unpublished, current];
  view.automationSchedule = [{ matchdayId: 9, bidDeadline: new Date(now + 6 * 3_600_000) }];
  view.allDependantPlayers = [{ id: 101, realPlayer: 21 }, { id: 102, realPlayer: 22 }, { id: 109, realPlayer: 29 }];
  view.existingMarketEntries = [
    { id: 40, matchday: old, dependantPlayerIds: [101, 102] },
    { id: 41, matchday: current, dependantPlayerIds: [109] },
  ];
  view.bids = [{ participant: 1, realPlayer: 21, matchdayMarket: 40, status: 'active' }];
  view.rebuildMarketFromDatabase();
  assert.equal(view.currentMatchday.id, 9);
  assert.deepEqual(view.marketDependantIds.map(row => row.dependantPlayerId), [101, 109]);
});

test('an old offer for the same player is never picked when opening a different market', () => {
  const view = new RealPlayerMarketCardComponent({ searchBidsByTournamentAndRealPlayer() { throw Error('unexpected lookup'); } });
  view.tournamentId = 1; view.marketId = 41; view.participantId = 1;
  view.player = { realPlayerId: 22, translatedValue: 100 };
  view.bidsByRealPlayerId = { 22: [
    { id: 2, participant: 1, matchdayMarket: 40, offeredAmount: 200 },
    { id: 3, participant: 1, matchdayMarket: 41, offeredAmount: 300 },
  ] };
  view.onBidClick();
  assert.equal(view.existingBidForSelectedPlayer?.id, 3);
});

test('editing a rival offer sends a patch and can use exactly the remaining available amount', () => {
  let update;
  const view = new RivalsRealPlayerListComponent({ patchNegotiation(input) { update = input; return { subscribe() {} }; } });
  view.participant = { id: 2 }; view.loggedParticipantId = 1;
  view.selectedPlayer = { dependantPlayerId: 4, translatedValue: 1e6 }; view.operationAmount = 4e6;
  view.participantById = new Map([[1, { availableMoney: 1e6 }], [2, { relatedNegotiations: [
    { id: 9, dependantPlayer: 4, buyerParticipant: 1, sellerParticipant: 2, status: 'active', reservedAmount: 3e6 },
  ] }]]);
  view.submitNegotiationOffer();
  assert.equal(update?.id, 9);
  assert.equal(update?.agreedAmount, 4e6);
});

test('negotiation rejection or acceptance errors are shown and a pending action cannot be submitted twice', () => {
  let callbacks, calls = 0;
  const request = () => { calls++; return { subscribe(observer) { callbacks = observer; } }; };
  const view = new InsideTournamentComponent({ acceptNegotiation: request, removeNegotiation: request }, {}, {}, {});
  view.participant = { id: 2 };
  const offer = { id: 7, buyerParticipant: 1, sellerParticipant: 2, status: 'active', agreedAmount: 2e6 };
  view.acceptNegotiation(offer); view.rejectNegotiation(offer);
  assert.equal(calls, 1);
  callbacks.error({ error: { message: 'El plantel está completo' } });
  assert.equal(view.negotiationActionError, 'El plantel está completo');
  view.rejectNegotiation(offer);
  assert.equal(calls, 2);
  callbacks.error({});
  assert.match(view.negotiationActionError, /Volvé a intentar/);
  assert.equal(view.isNegotiationActionPending(offer), false);
});

test('date ranking keeps retired participants and recorded zeroes, without adding people who have no result', () => {
  const view = new InsideTournamentComponent({}, {}, {}, {});
  view.participant = { id: 1, user: { username: 'Actual' }, totalScore: 20 };
  view.rivals = [
    { id: 2, user: { username: 'Rival' }, retiredAt: '2026-10-20', totalScore: 30 },
    { id: 3, user: { username: 'Ingreso tardío' }, totalScore: 0 },
    { id: 4, user: { username: 'Sin puntos' }, totalScore: 5 },
  ];
  view.allParticipantPoints = [
    { participant: { id: 1 }, matchday: { id: 9 }, matchdayPoints: 15 },
    { participant: 2, matchday: 9, matchdayPoints: 15 },
    { participant: 3, matchday: 10, matchdayPoints: 0 },
    { participant: 4, matchday: 9, matchdayPoints: 0 },
  ];
  view.selectedRankingScope = 9;
  view.onRankingScopeChange();
  assert.deepEqual(view.rankingRows, [
    { participantName: 'Actual', points: 15 },
    { participantName: 'Rival (retirado)', points: 15 },
    { participantName: 'Sin puntos', points: 0 },
  ]);
  assert.deepEqual(view.rankingRows.map((_, index) => view.rankAt(index)), [1, 1, 3]);
  view.selectedRankingScope = 'total';
  view.onRankingScopeChange();
  assert.deepEqual(view.rankingRows.map(row => row.participantName), ['Actual', 'Sin puntos', 'Ingreso tardío']);
});
