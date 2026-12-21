import { CommonModule } from '@angular/common';
import { AccessibleDialogDirective } from '../../components/accessible-dialog.directive';
import { Component, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { forkJoin, of } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { ApiService } from '../../servicios/api.service';
import { RequestCacheService } from '../../servicios/request-cache.service';
import { FootballPitchComponent, PitchPlayer, FORMATION_LAYOUTS } from '../../components/football-pitch/football-pitch.component';
import { RealPlayerMarketCardComponent } from '../../components/real-player-market-card/real-player-market-card.component';
import { RivalsRealPlayerListComponent } from '../../components/rivals-real-player-list/rivals-real-player-list.component';
import { DraftRoomComponent } from '../../components/draft-room/draft-room.component';

interface SquadPlayerView {
  id?: number;
  name: string;
  position: string;
  teamName: string;
  lastScore?: number;
}

@Component({
  selector: 'app-inside-tournament',
  standalone: true,
  imports: [CommonModule, FormsModule, FootballPitchComponent, RealPlayerMarketCardComponent, RivalsRealPlayerListComponent, AccessibleDialogDirective, DraftRoomComponent],
  templateUrl: './inside-tournament.component.html',
  styleUrl: './inside-tournament.component.scss'
})
export class InsideTournamentComponent implements OnInit {
  activeSection = 'home';
  readonly sections = [{ id: 'home', label: 'Inicio' }, { id: 'squad', label: 'Mi equipo' }, { id: 'market', label: 'Mercado' }, { id: 'league', label: 'Liga' }, { id: 'history', label: 'Historial' }];
  loadedAt: Date | null = null;
  historyRows: any[] = [];
  historyError = '';
  historyLoading = false;
  notice = '';
  isStartingTournament = false;
  startTournamentError = '';
  automationSchedule: any[] | null = null;
  readonly formations = ['4-4-2', '4-3-3', '3-4-3', '5-4-1'];
  selectedFormation = this.formations[0];

  tournament: any = null;
  participant: any = null;
  rivals: any[] = [];
  participantsOrdered: any[] = [];

  isLoading = true;
  errorMessage = '';

  squadPlayers: SquadPlayerView[] = [];
  substitutePlayers: SquadPlayerView[] = [];
  existingMarketEntries: any[] = [];
  negotiations: any[] = [];
  bids: any[] = [];
  startingPlayersForPitch: PitchPlayer[] = [];
  startingSlotsForPitch: { slotId: string; realPlayerId: number | null }[] = [];
  substitutePlayersForPitch: PitchPlayer[] = [];
  marketDependantIds: Array<{ dependantPlayerId: number; marketId: number; bidDeadline: number | null }> = [];
  filteredMarketDependantIds: typeof this.marketDependantIds = [];
  marketSearchTerm = '';
  marketPositionFilter = 'all';
  marketSortOption: 'nameAsc' | 'nameDesc' | 'scoreDesc' | 'scoreAsc' = 'nameAsc';
  showLoggedParticipantBids = false;

  marketDependantById: Record<number, any> = {};
  marketRealPlayerById: Record<number, any> = {};
  marketRealTeamNameById: Record<number, string> = {};
  marketPerformanceByRealPlayerId: Record<number, number> = {};
  marketBidsByRealPlayerId: Record<number, any[]> = {};
  translatedValuesByRealPlayerId: Record<number, number | null> = {};

  selectedRankingScope: 'total' | number = 'total';
  rankingRows: Array<{ participantName: string; points: number; }> = [];
  matchdaysForTournament: any[] = [];

  participantSquadId: number | null = null;
  participantCaptainRealPlayerId: number | null = null;

  tournamentId: number | null = null;
  tournamentLeagueId: number | null = null;
  private allParticipantSquads: any[] = [];
  private allRealPlayers: any[] = [];
  private allRealTeams: any[] = [];
  private allParticipantPoints: any[] = [];
  allPlayerPerformances: any[] = [];
  allDependantPlayers: any[] = [];
  allPlayerClauses: any[] = [];

  participantById = new Map<number, any>();
  realPlayerById = new Map<number, any>();
  dependantByRealPlayerId = new Map<number, any>();
  playerClauseByDependantId = new Map<number, any>();
  visibleNegotiations: any[] = [];
  showAcceptedNegotiations = false;
  negotiationActionError = '';
  readonly pendingNegotiationActions = new Set<number>();
  showNegotiationAmountModal = false;
  negotiationForAmountEdit: any = null;
  negotiationAmountInput = 0;
  negotiationAmountError = '';
  isSavingNegotiationAmount = false;
  serverClockSkewMs = 0;
  organizerOpen = false;
  organizerBusy = false;
  organizerError = '';
  confirmTournamentDeletion = false;
  nextOrganizerId: number | null = null;
  organizerForm = { participantLimit: null as number | null, registrationOpen: true, startAllowedAt: '', registrationClosesAt: '', transferMode: 'immediate' as 'immediate' | 'deferred' };

  constructor(
    private readonly apiService: ApiService,
    private readonly requestCacheService: RequestCacheService,
    private readonly route: ActivatedRoute,
    private readonly router: Router,
  ) {}

  ngOnInit(): void {
    const paramId = Number(this.route.snapshot.queryParamMap.get('tournamentId'));

    if (!Number.isFinite(paramId) || paramId <= 0) {
      this.errorMessage = 'No se recibió un torneo válido.';
      this.isLoading = false; this.loadedAt = new Date();
      return;
    }

    this.tournamentId = paramId;
    this.loadTournamentPage();
  }

  get participantName(): string {
    return localStorage.getItem('currentUsername') ?? 'Participante';
  }

  selectSection(section: string): void {
    if (this.isWaitingForStart && !['home', 'history'].includes(section)) return;
    this.activeSection = section;
    if (section !== 'history') return;
    this.historyLoading = true;
    this.historyError = '';
    this.apiService.searchTransactions(this.tournamentId).subscribe({
      next: response => {
        this.historyRows = [...response.data].sort((a: any, b: any) => new Date(b.creationDate).getTime() - new Date(a.creationDate).getTime());
        this.historyLoading = false;
      },
      error: () => { this.historyError = 'No se pudo cargar el historial. Volvé a abrir esta sección para reintentar.'; this.historyLoading = false; },
    });
  }

  /** Lobby or a draft still choosing players: squads, market and the other sections are not available yet. */
  get isWaitingForStart(): boolean { return this.tournament?.initialDrawState === 'waiting' || this.tournament?.initialDrawState === 'drafting'; }

  get isDraft(): boolean { return this.tournament?.mode === 'draft'; }

  /** The draft began: organizer controls are frozen until it ends (the room keeps its own live state). */
  onDraftStarted(): void {
    if (this.tournament) this.tournament = { ...this.tournament, initialDrawState: 'drafting' };
    this.organizerOpen = false;
  }

  /** The draft finished: reload everything (squads, market, points). */
  onDraftFinished(): void {
    this.refreshLobby();
  }

  onDraftRetired(): void {
    this.requestCacheService.invalidateByPrefix('tournaments');
    void this.router.navigate(['/landingPage']);
  }

  /** Retired members have read-only access; the server rejects any operation they attempt. */
  get isRetired(): boolean { return !!this.participant?.retiredAt; }

  get canStartTournament(): boolean {
    return this.isWaitingForStart && this.isOrganizer;
  }

  get isOrganizer(): boolean {
    const creator = this.tournament?.creatorUserId;
    return creator != null && Number(creator) === Number(localStorage.getItem('currentUserId'));
  }

  openOrganizer(): void {
    const localInput = (value: string | null | undefined) => {
      if (!value) return '';
      const date = new Date(value);
      if (!Number.isFinite(date.getTime())) return '';
      return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    };
    this.organizerForm = {
      participantLimit: this.tournament?.participantLimit ?? null,
      registrationOpen: this.tournament?.registrationOpen !== false,
      startAllowedAt: localInput(this.tournament?.startAllowedAt),
      registrationClosesAt: localInput(this.tournament?.registrationClosesAt),
      transferMode: this.tournament?.transferMode === 'deferred' ? 'deferred' : 'immediate',
    };
    this.organizerError = '';
    this.confirmTournamentDeletion = false;
    this.nextOrganizerId = null;
    this.organizerOpen = true;
  }

  saveOrganizerSettings(): void {
    if (!this.isOrganizer || this.organizerBusy) return;
    const { participantLimit, registrationOpen, startAllowedAt, registrationClosesAt, transferMode } = this.organizerForm;
    this.organizerError = '';
    if ([startAllowedAt, registrationClosesAt].some(value => value && !Number.isFinite(new Date(value).getTime()))) {
      this.organizerError = 'Ingresá una fecha y hora válidas.';
      return;
    }
    this.organizerBusy = true;
    this.apiService.saveTournamentSettings(this.tournamentId!, {
      participantLimit, registrationOpen,
      startAllowedAt: this.isWaitingForStart ? (startAllowedAt ? new Date(startAllowedAt).toISOString() : null) : undefined,
      registrationClosesAt: registrationClosesAt ? new Date(registrationClosesAt).toISOString() : null,
      // The transfer mode can only change before the start (same rule as the backend).
      ...(this.isWaitingForStart ? { transferMode } : {}),
    }).subscribe({
      next: response => {
        this.tournament = { ...this.tournament, ...response.data };
        this.requestCacheService.invalidateByPrefix('tournaments');
        this.organizerBusy = false;
        this.organizerOpen = false;
        this.notice = 'Configuración del torneo guardada.';
      },
      error: error => { this.organizerBusy = false; this.organizerError = error?.error?.message ?? 'No se pudo guardar.'; },
    });
  }

  delegateOrganization(): void {
    if (!this.isOrganizer || this.organizerBusy || !this.nextOrganizerId) return;
    this.organizerBusy = true;
    this.organizerError = '';
    this.apiService.changeTournamentOrganizer(this.tournamentId!, this.nextOrganizerId).subscribe({
      next: response => {
        this.tournament = { ...this.tournament, ...response.data };
        this.requestCacheService.invalidateByPrefix('tournaments');
        this.organizerBusy = false;
        this.organizerOpen = false;
        this.notice = 'La organización quedó a cargo del participante elegido.';
      },
      error: error => { this.organizerBusy = false; this.organizerError = error?.error?.message ?? 'No se pudo delegar.'; },
    });
  }

  deleteTournament(): void {
    if (!this.isOrganizer || !this.confirmTournamentDeletion || this.organizerBusy) return;
    this.organizerBusy = true;
    this.organizerError = '';
    this.apiService.removeTournament(this.tournamentId!).subscribe({
      next: () => {
        this.requestCacheService.invalidateByPrefix('tournaments');
        void this.router.navigate(['/landingPage']);
      },
      error: error => { this.organizerBusy = false; this.organizerError = error?.error?.message ?? 'No se pudo eliminar.'; },
    });
  }

  refreshLobby(): void {
    if (this.isStartingTournament || this.isLoading) return;
    for (const key of ['tournaments', 'participants', 'participant-squads', 'dependant-players', 'matchday-markets', 'player-clauses', 'bids']) this.requestCacheService.invalidateByPrefix(key);
    this.loadTournamentPage();
  }

  startTournament(): void {
    if (!this.canStartTournament || this.isStartingTournament || !this.tournamentId) return;
    this.isStartingTournament = true;
    this.startTournamentError = '';
    this.apiService.startTournament(this.tournamentId).subscribe({
      next: () => {
        this.isStartingTournament = false;
        for (const key of ['tournaments', 'participants', 'participant-squads', 'dependant-players', 'matchday-markets']) this.requestCacheService.invalidateByPrefix(key);
        this.notice = 'Torneo iniciado. Se sortearon los once de cada participante y se publicó el mercado.';
        this.loadTournamentPage();
      },
      error: error => { this.isStartingTournament = false; this.startTournamentError = error?.error?.message ?? 'No se pudo iniciar el torneo. Podés reintentar.'; },
    });
  }

  get currentMatchday(): any {
    const now = Date.now() + this.serverClockSkewMs;
    return this.existingMarketEntries
      .map(entry => this.marketMatchday(entry))
      .filter(date => (this.bidDeadline(date) ?? 0) > now)
      .sort((left, right) => new Date(left.startDate).getTime() - new Date(right.startDate).getTime() || left.id - right.id)[0];
  }

  private marketMatchday(entry: any): any {
    const id = this.extractId(entry.matchday);
    return entry.matchday && typeof entry.matchday === 'object' && entry.matchday.startDate
      ? entry.matchday : this.matchdaysForTournament.find(date => this.extractId(date) === id);
  }

  private bidDeadline(date: any): number | null {
    if (!date || date.closureCompletedAt || date.status === 'cancelled') return null;
    const schedule = this.automationSchedule?.find(row => row.matchdayId === this.extractId(date));
    if (schedule?.closureCompletedAt || schedule?.status === 'cancelled') return null;
    const deadline = date.autoUpdateAt ?? schedule?.bidDeadline;
    const time = deadline == null ? NaN : new Date(deadline).getTime();
    return Number.isFinite(time) ? time : null;
  }

  /** A league date still accepts bids, even if its market has not been published yet. */
  get hasUpcomingMatchday(): boolean {
    const now = Date.now() + this.serverClockSkewMs;
    return this.matchdaysForTournament.some(date => (this.bidDeadline(date) ?? 0) > now);
  }

  get currentBidDeadline(): number | null {
    return this.bidDeadline(this.currentMatchday);
  }

  get pendingNegotiations(): number {
    return this.negotiations.filter(n => this.canRespondToNegotiation(n)).length;
  }

  get scheduledClosure(): any {
    return this.automationSchedule?.find(d => d.matchdayId === this.extractId(this.currentMatchday));
  }

  get pendingMatchCount(): number {
    return this.automationSchedule?.reduce((sum, d) => sum + d.pendingMatches.length, 0) ?? 0;
  }

  rankAt(index: number): number {
    return this.rankingRows.findIndex(row => row.points === this.rankingRows[index].points) + 1;
  }

  statusLabel(status: string): string {
    return ({ active: 'Activa', countered: 'Contraoferta', accepted: 'Aceptada', rejected: 'Rechazada', cancelled: 'Cancelada', bid_purchase: 'Compra/venta por puja', negotiation_purchase: 'Transferencia negociada', instant_sale: 'Venta rápida', clause_execution: 'Compra/venta por cláusula', shielding_investment: 'Blindaje', refund: 'Reintegro', reserve: 'Reserva', release: 'Liberación de reserva', matchday_reward: 'Premio de fecha', initial_budget: 'Presupuesto inicial', admin_adjustment: 'Ajuste administrativo' } as Record<string, string>)[status] ?? status;
  }

  async copyInvitation(): Promise<void> {
    try {
      const link = new URL('/landingPage', location.origin);
      link.searchParams.set('invite', this.tournamentCode);
      await navigator.clipboard.writeText(link.toString());
      this.notice = 'Enlace copiado. Al abrirlo, tus amigos podrán confirmar la inscripción con el código.';
    }
    catch { this.notice = 'Compartí el código de invitación que figura arriba.'; }
  }

  get tournamentCode(): string {
    return this.tournament?.publicCode ?? 'Sin código';
  }


  get rankingScopeOptions(): Array<{ value: 'total' | number; label: string }> {
    const matchdayOptions = [...this.matchdaysForTournament]
      .sort((left: any, right: any) => Number(left?.matchdayNumber ?? 0) - Number(right?.matchdayNumber ?? 0))
      .map((matchday: any) => ({
        value: this.extractId(matchday) ?? 0,
        label: `Fecha ${Number(matchday?.matchdayNumber ?? 0)}`,
      }))
      .filter((option) => option.value > 0);

    return [{ value: 'total', label: 'Total' }, ...matchdayOptions];
  }

  get availableMoney(): number {
    return Number(this.participant?.availableMoney ?? this.participant?.bankBudget ?? 0);
  }

  get loggedParticipantBidSummaries(): Array<{ bidId: number; realPlayerName: string; amount: number }> {
    const participantId = this.loggedParticipantId;
    if (!participantId) return [];

    return this.bids
      .filter((bid: any) => this.extractId(bid?.participant) === participantId)
      .map((bid: any) => {
        const realPlayerId = this.extractId(bid?.realPlayer);
        const realPlayer = realPlayerId ? this.marketRealPlayerById[realPlayerId] : null;
        const fallbackPlayer = realPlayerId ? this.allRealPlayers.find((player: any) => this.extractId(player) === realPlayerId) : null;
        const amount = Number(bid?.offeredAmount ?? bid?.monto ?? 0);

        return {
          bidId: this.extractId(bid) ?? 0,
          realPlayerName: String(realPlayer?.name ?? fallbackPlayer?.name ?? `Player #${realPlayerId ?? '?'}`),
          amount: Number.isFinite(amount) ? amount : 0,
        };
      });
  }

  onRankingScopeChange(): void {
    this.rebuildRanking();
  }

  get hasShareableRanking(): boolean {
    const date = this.matchdaysForTournament.find(row => this.extractId(row) === this.selectedRankingScope);
    return Boolean(date?.closureCompletedAt && this.rankingRows.length);
  }

  openMatchdaySummary(): void {
    if (this.hasShareableRanking) void this.router.navigate(['/torneo', this.tournamentId, 'resumen', this.selectedRankingScope]);
  }

  goBack(): void {
    this.router.navigate(['/landingPage']);
  }

  onBidSaved(): void {
    this.refreshTournamentState('bid');
  }

  onSquadSaved(): void {
    this.refreshTournamentState('squad');
  }

  onMarketFiltersChange(): void {
    this.applyMarketFilters();
  }

  onNegotiationVisibilityToggle(): void {
    this.rebuildMapsAndNegotiationViews();
  }

  private loadTournamentPage(): void {
    this.isLoading = true;
    this.errorMessage = '';

    forkJoin({
      automationSchedule: this.apiService.getTournamentMatchdayAutomationSchedule({ tournamentId: this.tournamentId! }).pipe(catchError(() => of(null))),
      tournaments: this.requestCacheService.getOrSet(`tournaments:${localStorage.getItem("currentUserId")}:${this.tournamentId}`, () => this.apiService.searchTournaments(this.tournamentId), 60_000),
      participants: this.requestCacheService.getOrSet(`participants:${localStorage.getItem("currentUserId")}:${this.tournamentId}`, () => this.apiService.searchParticipants(this.tournamentId), 20_000),
      participantSquads: this.requestCacheService.getOrSet(`participant-squads:${localStorage.getItem("currentUserId")}:${this.tournamentId}`, () => this.apiService.searchParticipantSquads(this.tournamentId), 20_000),
      // Catalogs scoped to this tournament's league (plus players it references), not the whole database.
      realPlayers: this.requestCacheService.getOrSet(`real-players:tournament:${this.tournamentId}`, () => this.apiService.searchRealPlayers(this.tournamentId), 120_000),
      realTeams: this.requestCacheService.getOrSet(`real-teams:tournament:${this.tournamentId}`, () => this.apiService.searchRealTeams(this.tournamentId), 120_000),
      dependantPlayers: this.requestCacheService.getOrSet(`dependant-players:${localStorage.getItem("currentUserId")}:${this.tournamentId}`, () => this.apiService.searchDependantPlayers(this.tournamentId), 20_000),
      playerClauses: this.requestCacheService.getOrSet(`player-clauses:${localStorage.getItem("currentUserId")}:${this.tournamentId}`, () => this.apiService.searchPlayerClauses(this.tournamentId), 20_000),
      matchdayMarkets: this.requestCacheService.getOrSet(`matchday-markets:${localStorage.getItem("currentUserId")}:${this.tournamentId}`, () => this.apiService.searchMatchdayMarkets(this.tournamentId), 20_000),
      negotiations: this.requestCacheService.getOrSet(`negotiations:${localStorage.getItem("currentUserId")}:${this.tournamentId}`, () => this.apiService.searchNegotiations(this.tournamentId), 15_000),
      bids: this.requestCacheService.getOrSet(`bids:${localStorage.getItem("currentUserId")}:${this.tournamentId}`, () => this.apiService.searchBids(this.tournamentId), 15_000),
      matchdays: this.requestCacheService.getOrSet(`matchdays:tournament:${this.tournamentId}`, () => this.apiService.searchMatchdays(this.tournamentId), 120_000),
      participantMatchdayPoints: this.requestCacheService.getOrSet(`participant-matchday-points:${localStorage.getItem("currentUserId")}:${this.tournamentId}`, () => this.apiService.searchParticipantMatchdayPoints(this.tournamentId), 20_000),
      // Ratings only change at closures/recoveries: a longer cache avoids re-downloading them on every navigation.
      playerPerformances: this.requestCacheService.getOrSet(`player-performances:tournament:${this.tournamentId}`, () => this.apiService.searchPlayerPerformances({ tournamentId: this.tournamentId }), 300_000),
      serverTime: this.apiService.getServerTime().pipe(catchError(() => of(null))),
    }).subscribe({
      next: (response) => {
        this.automationSchedule = response.automationSchedule?.data ?? null;
        const serverNowMs = Number(response.serverTime?.data?.nowMs);
        if (Number.isFinite(serverNowMs) && serverNowMs > 0) {
          this.serverClockSkewMs = serverNowMs - Date.now();
        }

        const currentUserId = Number(localStorage.getItem('currentUserId'));

        this.tournament = response.tournaments.data.find((item: any) => this.extractId(item) === this.tournamentId) ?? null;
        if (!this.tournament) {
          this.errorMessage = 'No encontramos el torneo solicitado.';
          this.isLoading = false; this.loadedAt = new Date();
          return;
        }
        this.tournamentLeagueId = this.extractLeagueId(this.tournament);

        const tournamentParticipants = response.participants.data.filter((item: any) => this.extractTournamentId(item) === this.tournamentId);

        this.participant = tournamentParticipants.find((item: any) => this.extractId(item.user) === currentUserId) ?? null;
        if (!this.participant) {
          this.errorMessage = 'No estás unido a este torneo.';
          this.isLoading = false; this.loadedAt = new Date();
          return;
        }

        const currentParticipantId = this.extractId(this.participant);
        this.rivals = tournamentParticipants.filter((item: any) => this.extractId(item) !== currentParticipantId);
        this.participantsOrdered = [
          ...tournamentParticipants.filter((item: any) => this.extractId(item) === currentParticipantId),
          ...tournamentParticipants.filter((item: any) => !item.retiredAt && this.extractId(item) !== currentParticipantId),
        ];

        this.allParticipantSquads = response.participantSquads.data;
        this.allRealPlayers = response.realPlayers.data;
        this.allRealTeams = response.realTeams?.data ?? [];
        this.allDependantPlayers = response.dependantPlayers?.data ?? [];
        this.allPlayerClauses = response.playerClauses?.data ?? [];
        this.allParticipantPoints = response.participantMatchdayPoints.data;
        this.allPlayerPerformances = response.playerPerformances?.data ?? [];

        this.existingMarketEntries = response.matchdayMarkets.data.filter((item: any) => this.extractTournamentId(item) === this.tournamentId);
        this.negotiations = response.negotiations.data.filter((item: any) =>
          this.extractTournamentId(item) === this.tournamentId
          && !this.isHiddenNegotiationStatus(item?.status)
        );

        this.bids = response.bids.data.filter((bid: any) => this.extractTournamentId(bid) === this.tournamentId);

        this.matchdaysForTournament = response.matchdays.data
          .filter((matchday: any) => this.extractLeagueId(matchday) === this.extractLeagueId(this.tournament))
          .sort((left: any, right: any) => Number(left?.matchdayNumber ?? 0) - Number(right?.matchdayNumber ?? 0));

        this.selectedRankingScope = 'total';
        const leagueId = Number(this.tournamentLeagueId ?? 0);
        this.apiService.searchRealPlayerLeagueValuesByLeagueId(leagueId).pipe(
          catchError(() => of({ message: 'league values unavailable', data: [] as any[] })),
        ).subscribe({
          next: (leagueValuesResponse: any) => {
            this.translatedValuesByRealPlayerId = this.buildTranslatedValuesByRealPlayerId(leagueValuesResponse?.data ?? []);
            this.rebuildMapsAndNegotiationViews();
            this.rebuildSquadFromFormation();
            this.rebuildMarketFromDatabase();
            this.rebuildMarketReferenceData();
            this.rebuildRanking();
            this.isLoading = false; this.loadedAt = new Date();
          },
          error: () => {
            this.translatedValuesByRealPlayerId = {};
            this.rebuildMapsAndNegotiationViews();
            this.rebuildSquadFromFormation();
            this.rebuildMarketFromDatabase();
            this.rebuildMarketReferenceData();
            this.rebuildRanking();
            this.isLoading = false; this.loadedAt = new Date();
          },
        });
      },
      error: (error) => {
        this.errorMessage = error?.error?.message ?? 'No se pudo cargar el torneo.';
        this.isLoading = false; this.loadedAt = new Date();
      }
    });
  }

  private normalizeIdCollection(value: unknown): number[] {
    if (Array.isArray(value)) {
      return value
        .map((item) => Number.parseInt(String(item), 10))
        .filter((item) => Number.isFinite(item) && item > 0);
    }

    if (typeof value === 'string' && value.trim()) {
      try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed)) {
          return parsed
            .map((item) => Number.parseInt(String(item), 10))
            .filter((item) => Number.isFinite(item) && item > 0);
        }
      } catch {
        return value
          .split(',')
          .map((item) => Number.parseInt(item.replace(/[\[\]{}\s]/g, ''), 10))
          .filter((item) => Number.isFinite(item) && item > 0);
      }
    }

    return [];
  }

  private normalizeDependantIdCollection(value: unknown): number[] {
    if (Array.isArray(value)) {
      return value
        .map((item) => this.extractId(item))
        .filter((item): item is number => Number.isFinite(item) && (item ?? 0) > 0);
    }

    const normalized = this.normalizeIdCollection(value);
    if (normalized.length > 0) return normalized;

    const single = this.extractId(value);
    return single && single > 0 ? [single] : [];
  }

  private rebuildSquadFromFormation(): void {
    const participantId = this.extractId(this.participant);
    if (!participantId) {
      this.squadPlayers = [];
      this.substitutePlayers = [];
      this.startingPlayersForPitch = [];
      this.startingSlotsForPitch = [];
      this.substitutePlayersForPitch = [];
      this.participantSquadId = null;
      this.participantCaptainRealPlayerId = null;
      return;
    }

    const squadEntry = this.allParticipantSquads.find((item) => this.extractId(item.participant) === participantId);
    this.participantSquadId = this.extractId(squadEntry);
    this.participantCaptainRealPlayerId = this.extractId(
      squadEntry?.captainRealPlayerId ?? squadEntry?.captain_real_player_id
    );

    this.selectedFormation = String(squadEntry?.formation ?? this.formations[0]);

    const rawStarting = squadEntry?.startingRealPlayersIds ?? [];
    this.startingSlotsForPitch = squadEntry?.startingSlots ?? (FORMATION_LAYOUTS[this.selectedFormation] ?? FORMATION_LAYOUTS['4-4-2'])
      .map((slot, index) => ({ slotId: slot.slotId, realPlayerId: rawStarting[index] || null }));
    const startingRealPlayerIds = this.normalizeIdCollection(
      squadEntry?.startingRealPlayersIds ?? squadEntry?.starting_real_players_ids ?? squadEntry?.realPlayerIds ?? squadEntry?.real_player_ids
    );

    const substitutesRealPlayersIds = this.normalizeIdCollection(
      squadEntry?.substitutesRealPlayersIds ?? squadEntry?.substitutes_real_players_ids
    );

    const mapToPlayerView = (player: any): SquadPlayerView => ({
      id: this.extractId(player) ?? undefined,
      name: player.name ?? `Player ${this.extractId(player) ?? '?'}`,
      position: String(player.position ?? ''),
      teamName: player.realTeam?.name ?? 'Sin equipo',
    });

    const realPlayerById = new Map<number, any>();
    for (const player of this.allRealPlayers) {
      const id = this.extractId(player);
      if (id !== null) {
        realPlayerById.set(id, player);
      }
    }

    this.squadPlayers = startingRealPlayerIds
      .map((id) => realPlayerById.get(id))
      .filter((player) => !!player)
      .map(mapToPlayerView);

    this.substitutePlayers = substitutesRealPlayersIds
      .map((id) => realPlayerById.get(id))
      .filter((player) => !!player)
      .map(mapToPlayerView);

    this.startingPlayersForPitch = this.squadPlayers.map((player) => ({ ...player }));
    this.substitutePlayersForPitch = this.substitutePlayers.map((player) => ({ ...player }));
  }

  private rebuildMarketFromDatabase(): void {
    const dependantById = new Map(this.allDependantPlayers.map(player => [this.extractId(player), player]));
    this.marketDependantIds = this.existingMarketEntries.flatMap((entry: any) => {
      const marketId = this.extractId(entry) ?? 0;
      const bidDeadline = this.bidDeadline(this.marketMatchday(entry));
      const canBid = bidDeadline !== null && bidDeadline > Date.now() + this.serverClockSkewMs;
      const cancellable = new Set(this.bids
        .filter(bid => bid.status === 'active' && this.extractId(bid.matchdayMarket) === marketId && this.extractId(bid.participant) === this.loggedParticipantId)
        .map(bid => this.extractId(bid.realPlayer)));
      const dependantIds = this.normalizeDependantIdCollection(
        entry.dependantPlayerIds
        ?? entry.dependant_player_ids
        ?? entry.dependantPlayersIds
        ?? entry.dependant_players_ids
        ?? entry.dependantPlayers
        ?? entry.dependant_players
        ?? entry.dependantPlayerId
        ?? entry.dependant_player_id
        ?? entry.dependantPlayer
        ?? entry.dependant_player
      );
      return dependantIds.filter(depId => canBid || cancellable.has(this.extractDependantRealPlayerId(dependantById.get(depId)))).map(depId => ({
        dependantPlayerId: depId,
        marketId,
        bidDeadline,
      }));
    });
    this.applyMarketFilters();
  }

  private rebuildMarketReferenceData(): void {
    const dependantById: Record<number, any> = {};
    for (const dependant of this.allDependantPlayers) {
      const dependantId = this.extractId(dependant);
      if (dependantId) {
        dependantById[dependantId] = dependant;
      }
    }

    const realPlayerById: Record<number, any> = {};
    for (const player of this.allRealPlayers) {
      const playerId = this.extractId(player);
      if (playerId) {
        realPlayerById[playerId] = { ...player };
      }
    }

    const teamNameById: Record<number, string> = {};
    for (const team of this.allRealTeams) {
      const teamId = this.extractId(team);
      if (teamId) {
        teamNameById[teamId] = String(team?.name ?? 'Sin equipo');
      }
    }

    const performanceByRealPlayerId: Record<number, number> = {};
    for (const perf of this.allPlayerPerformances) {
      const realPlayerId = this.extractId((perf as any)?.realPlayer);
      if (!realPlayerId) continue;
      performanceByRealPlayerId[realPlayerId] = Number(performanceByRealPlayerId[realPlayerId] ?? 0) + Number((perf as any)?.pointsObtained ?? 0);
    }

    const bidsByRealPlayerId: Record<number, any[]> = {};
    for (const bid of this.bids) {
      const realPlayerId = this.extractId((bid as any)?.realPlayer);
      if (!realPlayerId) continue;
      if (!Array.isArray(bidsByRealPlayerId[realPlayerId])) {
        bidsByRealPlayerId[realPlayerId] = [];
      }
      bidsByRealPlayerId[realPlayerId].push(bid);
    }

    this.marketDependantById = dependantById;
    this.marketRealPlayerById = realPlayerById;
    this.marketRealTeamNameById = teamNameById;
    this.marketPerformanceByRealPlayerId = performanceByRealPlayerId;
    this.marketBidsByRealPlayerId = bidsByRealPlayerId;
    this.applyMarketFilters();
  }

  get marketPositionOptions(): Array<{ value: string; label: string }> {
    return [
      { value: 'all', label: 'Todas las posiciones' },
      { value: 'goalkeeper', label: 'Arquero' },
      { value: 'defender', label: 'Defensor' },
      { value: 'midfielder', label: 'Mediocampista' },
      { value: 'forward', label: 'Delantero' },
    ];
  }

  private applyMarketFilters(): void {
    const term = this.marketSearchTerm.trim().toLocaleLowerCase();
    const selectedPosition = this.marketPositionFilter;

    let visible = [...this.marketDependantIds].filter((item) => {
      const dependant = this.marketDependantById[item.dependantPlayerId];
      const realPlayerId = this.extractDependantRealPlayerId(dependant);
      const realPlayer = realPlayerId ? this.marketRealPlayerById[realPlayerId] : null;
      const name = String(realPlayer?.name ?? '').toLocaleLowerCase();
      const position = String(realPlayer?.position ?? '').toLocaleLowerCase();

      const matchesName = !term || name.includes(term);
      const matchesPosition = selectedPosition === 'all' || position === selectedPosition;
      return matchesName && matchesPosition;
    });

    visible.sort((left, right) => {
      const leftDependant = this.marketDependantById[left.dependantPlayerId];
      const rightDependant = this.marketDependantById[right.dependantPlayerId];
      const leftRealPlayerId = this.extractDependantRealPlayerId(leftDependant);
      const rightRealPlayerId = this.extractDependantRealPlayerId(rightDependant);
      const leftPlayer = leftRealPlayerId ? this.marketRealPlayerById[leftRealPlayerId] : null;
      const rightPlayer = rightRealPlayerId ? this.marketRealPlayerById[rightRealPlayerId] : null;

      const leftName = String(leftPlayer?.name ?? '');
      const rightName = String(rightPlayer?.name ?? '');
      const leftScore = Number(this.marketPerformanceByRealPlayerId[leftRealPlayerId ?? 0] ?? 0);
      const rightScore = Number(this.marketPerformanceByRealPlayerId[rightRealPlayerId ?? 0] ?? 0);

      if (this.marketSortOption === 'nameDesc') {
        return rightName.localeCompare(leftName, 'es');
      }

      if (this.marketSortOption === 'scoreDesc') {
        return rightScore - leftScore;
      }

      if (this.marketSortOption === 'scoreAsc') {
        return leftScore - rightScore;
      }

      return leftName.localeCompare(rightName, 'es');
    });

    this.filteredMarketDependantIds = visible;
  }

  private rebuildRanking(): void {
    const participants = [this.participant, ...this.rivals].filter(Boolean);
    const selectedMatchdayId = Number(this.selectedRankingScope);
    if (this.selectedRankingScope === 'total' || !Number.isSafeInteger(selectedMatchdayId) || selectedMatchdayId <= 0) {
      this.rankingRows = participants
        .filter(participant => !participant.retiredAt)
        .map((participant) => ({
          participantName: this.resolveParticipantName(participant),
          points: Number(participant?.totalScore ?? 0),
        }))
        .sort((a, b) => b.points - a.points);
      return;
    }

    const participantsById = new Map(participants.map(participant => [this.extractId(participant), participant]));
    this.rankingRows = this.allParticipantPoints
      .filter(row => this.extractId(row.matchday) === selectedMatchdayId)
      .map(row => {
        const participant = participantsById.get(this.extractId(row.participant)) ?? row.participant;
        return { participantName: this.resolveParticipantName(participant), points: Number(row.matchdayPoints) };
      })
      .sort((a, b) => b.points - a.points);
  }

  get loggedParticipantId(): number {
    return this.extractId(this.participant) ?? 0;
  }

  get isClauseEnabled(): boolean {
    const clauseDate = this.tournament?.clauseEnableDate ? new Date(this.tournament.clauseEnableDate) : null;
    if (!clauseDate || Number.isNaN(clauseDate.getTime())) {
      return false;
    }

    return clauseDate.getTime() <= Date.now() + this.serverClockSkewMs;
    //return true;
  }

  getParticipantSquad(participant: any): any | null {
    const participantId = this.extractId(participant);
    if (!participantId) return null;
    return this.allParticipantSquads.find((item) => this.extractId(item.participant) === participantId) ?? null;
  }

  getNegotiationPlayerName(negotiation: any): string {
    const dependantId = this.extractId(negotiation?.dependantPlayer) ?? 0;
    const dependant = this.allDependantPlayers.find((item) => this.extractId(item) === dependantId);
    const realPlayerId = this.extractDependantRealPlayerId(dependant) ?? 0;
    const realPlayer = this.realPlayerById.get(realPlayerId);
    return realPlayer?.name ?? `Jugador #${realPlayerId || '?'}`;
  }

  isNegotiationBuyer(negotiation: any): boolean {
    return this.extractId(negotiation?.buyerParticipant) === this.loggedParticipantId;
  }

  canCancelNegotiation(negotiation: any): boolean {
    return this.isNegotiationBuyer(negotiation) && String(negotiation?.status ?? '').toLowerCase() !== 'accepted';
  }

  isNegotiationSeller(negotiation: any): boolean {
    return this.extractId(negotiation?.sellerParticipant) === this.loggedParticipantId;
  }

  canRespondToNegotiation(negotiation: any): boolean {
    return this.getNegotiationResponderParticipantId(negotiation) === this.loggedParticipantId;
  }

  canAcceptNegotiation(negotiation: any): boolean {
    return this.getNegotiationAcceptHint(negotiation) === null;
  }

  isNegotiationActionPending(negotiation: any): boolean {
    const id = this.extractId(negotiation);
    return id !== null && this.pendingNegotiationActions.has(id);
  }

  getNegotiationAcceptHint(negotiation: any): string | null {
    if (!this.canRespondToNegotiation(negotiation)) return null;

    const buyerId = this.extractId(negotiation?.buyerParticipant) ?? 0;
    const buyer = this.participantById.get(buyerId);
    const amount = Number(negotiation?.agreedAmount ?? 0);
    const buyerAvailable = Number(buyer?.availableMoney ?? 0);

    if (!Number.isFinite(amount) || amount <= 0) return 'La negociación no tiene un monto válido.';

    if (buyerId === this.loggedParticipantId && amount - Number(negotiation?.reservedAmount ?? 0) > buyerAvailable) {
      return `No se puede aceptar: el monto supera tu disponible ($${buyerAvailable.toLocaleString('es-AR')}).`;
    }

    return null;
  }

  openCounterNegotiationModal(negotiation: any): void {
    if (!this.canRespondToNegotiation(negotiation)) return;
    this.negotiationForAmountEdit = negotiation;
    this.negotiationAmountInput = Number(negotiation?.agreedAmount ?? 0);
    this.negotiationAmountError = '';
    this.isSavingNegotiationAmount = false;
    this.showNegotiationAmountModal = true;
  }

  closeCounterNegotiationModal(): void {
    if (this.isSavingNegotiationAmount) return;
    this.showNegotiationAmountModal = false;
    this.negotiationForAmountEdit = null;
    this.negotiationAmountInput = 0;
    this.negotiationAmountError = '';
    this.isSavingNegotiationAmount = false;
  }

  cancelNegotiation(negotiation: any): void {
    if (!this.canCancelNegotiation(negotiation)) return;
    this.rollbackNegotiationAndDelete(negotiation);
  }

  rejectNegotiation(negotiation: any): void {
    if (!this.canRespondToNegotiation(negotiation)) return;
    this.rollbackNegotiationAndDelete(negotiation);
  }

  saveNegotiationAmountChange(): void {
    const negotiation = this.negotiationForAmountEdit;
    if (!negotiation) return;
    if (!this.canRespondToNegotiation(negotiation)) {
      this.negotiationAmountError = 'No te toca responder esta oferta.';
      return;
    }

    const nextAmount = Number(this.negotiationAmountInput);
    if (!Number.isFinite(nextAmount) || nextAmount <= 0) {
      this.negotiationAmountError = 'Ingresá un monto válido.';
      return;
    }

    const buyerId = this.extractId(negotiation?.buyerParticipant) ?? 0;
    const sellerId = this.extractId(negotiation?.sellerParticipant) ?? 0;
    const buyer = this.participantById.get(buyerId);
    if (!buyer) return;

    const dependantId = this.extractId(negotiation?.dependantPlayer) ?? 0;
    const dependant = this.allDependantPlayers.find((item) => this.extractId(item) === dependantId);
    const realPlayerId = this.extractDependantRealPlayerId(dependant) ?? 0;
    const realPlayer = this.realPlayerById.get(realPlayerId);
    const translatedValue = Number(realPlayer?.translatedValue ?? 0);
    if (nextAmount <= translatedValue) {
      this.negotiationAmountError = `El nuevo monto debe ser mayor al translatedValue ($${translatedValue.toLocaleString('es-AR')}).`;
      return;
    }

    const buyerAvailable = Number(buyer?.availableMoney ?? 0);

    if (buyerId === this.loggedParticipantId && nextAmount - Number(negotiation?.reservedAmount ?? 0) > buyerAvailable) {
      this.negotiationAmountError = `El monto supera tu disponible ($${buyerAvailable.toLocaleString('es-AR')}).`;
      return;
    }
    this.isSavingNegotiationAmount = true;

    this.apiService.patchNegotiation({
      id: this.extractId(negotiation)!,
      agreedAmount: nextAmount,
      status: this.loggedParticipantId === sellerId ? 'countered' : 'active',
      publicationDate: new Date(),
    }).subscribe({
      next: () => {
        this.isSavingNegotiationAmount = false;
        this.closeCounterNegotiationModal();
        this.refreshTournamentState('negotiation');
      },
      error: (error: any) => {
        this.negotiationAmountError = error?.error?.message ?? 'No se pudo actualizar el monto.';
        this.isSavingNegotiationAmount = false;
      },
    });
  }

  acceptNegotiation(negotiation: any): void {
    if (this.canRespondToNegotiation(negotiation) && this.canAcceptNegotiation(negotiation)) {
      this.submitNegotiationAction(negotiation, 'accept');
    }
  }

  onRivalListUpdated(): void {
    this.refreshTournamentState('negotiation');
  }

  private rollbackNegotiationAndDelete(negotiation: any): void {
    this.submitNegotiationAction(negotiation, 'remove');
  }

  private submitNegotiationAction(negotiation: any, action: 'accept' | 'remove'): void {
    const id = this.extractId(negotiation);
    if (!id || this.pendingNegotiationActions.has(id)) return;
    this.negotiationActionError = '';
    this.pendingNegotiationActions.add(id);
    const request = action === 'accept' ? this.apiService.acceptNegotiation(id) : this.apiService.removeNegotiation(id);
    request.subscribe({
      next: response => {
        this.pendingNegotiationActions.delete(id);
        if (action === 'accept' && this.tournament?.transferMode === 'deferred' && !response?.data?.effectiveDate) {
          this.notice = 'Transferencia confirmada. Se aplicará al cierre de la fecha.';
        }
        this.refreshTournamentState('negotiation');
      },
      error: error => {
        this.pendingNegotiationActions.delete(id);
        this.negotiationActionError = error?.error?.message ?? 'No se pudo completar la acción. Volvé a intentar.';
      },
    });
  }



  private refreshTournamentState(reason: 'bid' | 'squad' | 'negotiation'): void {
    this.isLoading = true;
    this.errorMessage = '';

    if (reason === 'bid') {
      this.requestCacheService.invalidateByPrefix('bids');
      this.requestCacheService.invalidateByPrefix('participants');
    }

    if (reason === 'squad') {
      this.requestCacheService.invalidateByPrefix('participant-squads');
    }

    if (reason === 'negotiation') {
      this.requestCacheService.invalidateByPrefix('negotiations');
      this.requestCacheService.invalidateByPrefix('participants');
      this.requestCacheService.invalidateByPrefix('participant-squads');
    }

    this.requestCacheService.invalidateByPrefix('matchday-markets');
    this.requestCacheService.invalidateByPrefix('dependant-players');
    this.requestCacheService.invalidateByPrefix('player-clauses');

    forkJoin({
      automationSchedule: this.apiService.getTournamentMatchdayAutomationSchedule({ tournamentId: this.tournamentId! }).pipe(catchError(() => of(null))),
      participants: this.requestCacheService.getOrSet(`participants:${localStorage.getItem("currentUserId")}:${this.tournamentId}`, () => this.apiService.searchParticipants(this.tournamentId), 20_000),
      participantSquads: this.requestCacheService.getOrSet(`participant-squads:${localStorage.getItem("currentUserId")}:${this.tournamentId}`, () => this.apiService.searchParticipantSquads(this.tournamentId), 20_000),
      dependantPlayers: this.requestCacheService.getOrSet(`dependant-players:${localStorage.getItem("currentUserId")}:${this.tournamentId}`, () => this.apiService.searchDependantPlayers(this.tournamentId), 20_000),
      playerClauses: this.requestCacheService.getOrSet(`player-clauses:${localStorage.getItem("currentUserId")}:${this.tournamentId}`, () => this.apiService.searchPlayerClauses(this.tournamentId), 20_000),
      matchdayMarkets: this.requestCacheService.getOrSet(`matchday-markets:${localStorage.getItem("currentUserId")}:${this.tournamentId}`, () => this.apiService.searchMatchdayMarkets(this.tournamentId), 20_000),
      negotiations: this.requestCacheService.getOrSet(`negotiations:${localStorage.getItem("currentUserId")}:${this.tournamentId}`, () => this.apiService.searchNegotiations(this.tournamentId), 15_000),
      bids: this.requestCacheService.getOrSet(`bids:${localStorage.getItem("currentUserId")}:${this.tournamentId}`, () => this.apiService.searchBids(this.tournamentId), 15_000),
      participantMatchdayPoints: this.requestCacheService.getOrSet(`participant-matchday-points:${localStorage.getItem("currentUserId")}:${this.tournamentId}`, () => this.apiService.searchParticipantMatchdayPoints(this.tournamentId), 20_000),
      realPlayerLeagueValues: this.getLeagueValuesRequest$(),
    }).subscribe({
      next: (response) => {
        this.automationSchedule = response.automationSchedule?.data ?? null;
        const currentUserId = Number(localStorage.getItem('currentUserId'));
        const tournamentParticipants = response.participants.data.filter((item: any) => this.extractTournamentId(item) === this.tournamentId);

        this.participant = tournamentParticipants.find((item: any) => this.extractId(item.user) === currentUserId) ?? this.participant;
        const currentParticipantId = this.extractId(this.participant);

        this.rivals = tournamentParticipants.filter((item: any) => this.extractId(item) !== currentParticipantId);
        this.participantsOrdered = [
          ...tournamentParticipants.filter((item: any) => this.extractId(item) === currentParticipantId),
          ...tournamentParticipants.filter((item: any) => !item.retiredAt && this.extractId(item) !== currentParticipantId),
        ];

        this.allParticipantSquads = response.participantSquads.data;
        this.allDependantPlayers = response.dependantPlayers?.data ?? [];
        this.allPlayerClauses = response.playerClauses?.data ?? [];
        this.allParticipantPoints = response.participantMatchdayPoints.data;
        this.translatedValuesByRealPlayerId = this.buildTranslatedValuesByRealPlayerId(response.realPlayerLeagueValues?.data ?? []);

        this.existingMarketEntries = response.matchdayMarkets.data.filter((item: any) => this.extractTournamentId(item) === this.tournamentId);
        this.negotiations = response.negotiations.data.filter((item: any) =>
          this.extractTournamentId(item) === this.tournamentId
          && !this.isHiddenNegotiationStatus(item?.status)
        );

        this.bids = response.bids.data.filter((bid: any) => this.extractTournamentId(bid) === this.tournamentId);

        this.rebuildMapsAndNegotiationViews();
        this.rebuildSquadFromFormation();
        this.rebuildMarketFromDatabase();
        this.rebuildMarketReferenceData();
        this.rebuildRanking();

        this.isLoading = false; this.loadedAt = new Date();
      },
      error: (error) => {
        this.errorMessage = error?.error?.message ?? 'No se pudo refrescar el torneo.';
        this.isLoading = false; this.loadedAt = new Date();
      },
    });
  }

  private rebuildMapsAndNegotiationViews(): void {
    this.participantById = new Map<number, any>();
    for (const participant of [this.participant, ...this.rivals]) {
      const id = this.extractId(participant);
      if (id) {
        const squad = this.allParticipantSquads.find((item) => this.extractId(item.participant) === id) ?? null;
        this.participantById.set(id, { ...participant, participantSquad: squad, relatedNegotiations: [] });
      }
    }

    // One pass over performances instead of filtering them again for every player.
    const scoreByPlayer = new Map<number, number>();
    for (const perf of this.allPlayerPerformances as any[]) {
      const id = this.extractId(perf?.realPlayer ?? perf?.real_player ?? perf?.realPlayerId ?? perf?.real_player_id);
      if (id) scoreByPlayer.set(id, (scoreByPlayer.get(id) ?? 0) + Number(perf?.pointsObtained ?? 0));
    }
    this.realPlayerById = new Map<number, any>();
    for (const player of this.allRealPlayers) {
      const playerId = this.extractId(player);
      if (!playerId) continue;
      this.realPlayerById.set(playerId, { ...player, totalScore: scoreByPlayer.get(playerId) ?? 0 });
    }

    this.dependantByRealPlayerId = new Map<number, any>();
    for (const dependant of this.allDependantPlayers) {
      if (this.extractTournamentId(dependant) !== this.tournamentId) continue;
      const realPlayerId = this.extractDependantRealPlayerId(dependant);
      if (realPlayerId) {
        this.dependantByRealPlayerId.set(realPlayerId, dependant);
      }
    }

    this.playerClauseByDependantId = new Map<number, any>();
    for (const clause of this.allPlayerClauses) {
      if (this.extractTournamentId(clause) !== this.tournamentId) continue;
      const dependantId = this.extractId(clause?.dependantPlayer);
      if (dependantId) {
        this.playerClauseByDependantId.set(dependantId, clause);
      }
    }

    this.visibleNegotiations = this.negotiations.filter((item: any) => {
      const isRelatedToLoggedParticipant = this.extractId(item?.buyerParticipant) === this.loggedParticipantId
        || this.extractId(item?.sellerParticipant) === this.loggedParticipantId;

      if (!isRelatedToLoggedParticipant) {
        return false;
      }

      const isAccepted = this.isAcceptedNegotiationStatus(item?.status);
      if (this.showAcceptedNegotiations) {
        return isAccepted;
      }

      return this.isActiveNegotiationStatus(item?.status);
    });

    for (const negotiation of this.negotiations) {
      if (!this.isActiveNegotiationStatus(negotiation.status)) continue;
      const sellerId = this.extractId(negotiation?.sellerParticipant);
      const buyerId = this.extractId(negotiation?.buyerParticipant);
      if (sellerId && this.participantById.has(sellerId)) {
        this.participantById.get(sellerId).relatedNegotiations.push(negotiation);
      }
      if (buyerId && this.participantById.has(buyerId)) {
        this.participantById.get(buyerId).relatedNegotiations.push(negotiation);
      }
    }
  }

  private getLeagueValuesRequest$() {
    const leagueId = Number(this.tournamentLeagueId ?? this.extractLeagueId(this.tournament) ?? 0);
    if (!Number.isFinite(leagueId) || leagueId <= 0) {
      return of({ message: 'leagueId unavailable', data: [] as any[] });
    }

    return this.apiService.searchRealPlayerLeagueValuesByLeagueId(leagueId).pipe(
      catchError(() => of({ message: 'league values unavailable', data: [] as any[] })),
    );
  }

  private buildTranslatedValuesByRealPlayerId(rows: any[]): Record<number, number | null> {
    const out: Record<number, number | null> = {};
    const leagueId = Number(this.tournamentLeagueId ?? this.extractLeagueId(this.tournament) ?? 0);

    for (const row of (Array.isArray(rows) ? rows : [])) {
      const rowLeagueId = Number(row?.leagueId ?? row?.league_id ?? this.extractId(row?.league));
      if (Number.isFinite(leagueId) && leagueId > 0 && rowLeagueId !== leagueId) continue;
      const realPlayerId = Number(
        row?.realPlayerId
        ?? row?.real_player_id
        ?? this.extractId(row?.realPlayer)
        ?? this.extractId(row?.real_player),
      );
      if (!Number.isFinite(realPlayerId) || realPlayerId <= 0) continue;
      const raw = row?.translatedValue ?? row?.translated_value;
      const translated = typeof raw === 'number' || (typeof raw === 'string' && raw.trim()) ? Number(raw) : NaN;
      out[realPlayerId] = Number.isFinite(translated) ? translated : null;
    }

    return out;
  }

  private getNegotiationResponderParticipantId(negotiation: any): number | null {
    const status = String(negotiation?.status ?? 'active');
    const sellerId = this.extractId(negotiation?.sellerParticipant);
    const buyerId = this.extractId(negotiation?.buyerParticipant);

    if (status === 'countered') {
      return buyerId;
    }

    if (status === 'active') {
      return sellerId;
    }

    return null;
  }

  private isAcceptedNegotiationStatus(statusRaw: unknown): boolean {
    const status = String(statusRaw ?? '').trim().toLocaleLowerCase();
    return status === 'accepted' || status === 'acepted';
  }

  private isActiveNegotiationStatus(statusRaw: unknown): boolean {
    const status = String(statusRaw ?? '').trim().toLocaleLowerCase();
    return status === 'active' || status === 'countered';
  }

  private isHiddenNegotiationStatus(statusRaw: unknown): boolean {
    const status = String(statusRaw ?? '').trim().toLocaleLowerCase();
    return status === 'rejected'
      || status === 'rejected_by_seller'
      || status === 'rejected_by_buyer'
      || status === 'cancelled'
      || status === 'canceled';
  }

  private resolveParticipantName(participant: any): string {
    if (participant?.user && typeof participant.user === 'object' && participant.user.username) {
        return participant.user.username + (participant.retiredAt ? ' (retirado)' : '');
    }

    const participantId = this.extractId(participant);
    const currentParticipantId = this.extractId(this.participant);
    if (participantId !== null && currentParticipantId !== null && participantId === currentParticipantId) {
      return this.participantName;
    }

    return `Participant #${participantId ?? '?'}`;
  }

  private extractId(value: unknown): number | null {
    if (typeof value === 'number') {
      return Number.isFinite(value) ? value : null;
    }

    if (typeof value === 'string' && value.trim()) {
      const parsed = Number.parseInt(value.trim(), 10);
      return Number.isFinite(parsed) ? parsed : null;
    }

    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>;

      if (record['id'] !== undefined) {
        return this.extractId(record['id']);
      }
    }

    return null;
  }

  private extractDependantRealPlayerId(dependant: any): number | null {
    return this.extractId(
      dependant?.realPlayer
      ?? dependant?.real_player
      ?? dependant?.realPlayerId
      ?? dependant?.real_player_id
    );
  }

  private extractTournamentId(record: any): number | null {
    return this.extractId(
      record?.tournament
      ?? record?.tournament_id
      ?? record?.tournamentId
    );
  }

  private extractLeagueId(record: any): number | null {
    return this.extractId(
      record?.league
      ?? record?.league_id
      ?? record?.leagueId
    );
  }

  goToFixture(): void {
    const leagueId = this.extractLeagueId(this.tournament);

    if (leagueId) {
      this.router.navigate(['/fixture'], { queryParams: { leagueId } });
      return;
    }

    this.router.navigate(['/fixture']);
  }
}
