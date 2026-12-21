import { CommonModule, JsonPipe } from '@angular/common';
import { Component } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { forkJoin, interval, timer } from 'rxjs';
import { exhaustMap, finalize, map, switchMap, takeWhile, timeout } from 'rxjs/operators';
import {
  ApiService,
  BuildCompetitionFixtureJob,
  SyncLeagueKnockoutStageJob,
  SyncPlayedResultsJob,
  SyncPlayersByLeagueJob,
  TranslatePricesJob,
} from '../../servicios/api.service';
import { AuthService } from '../../servicios/auth.service';
import { EditEntitiesComponent } from './edit-entities.component';
import { SchedulerAdminComponent } from './scheduler-admin.component';
import { EntityPickerComponent, PickerOption } from '../../components/entity-picker/entity-picker.component';
import {
  OPTIONAL_FIELDS, PICKER_FIELDS, PickerFieldConfig, PickerKind, leagueOptions, matchOptions, matchdayOptions, sportOptions, ultSeasonOptions,
} from './superadmin-pickers';

import { ActionField, SuperadminAction, SUPERADMIN_ACTION_CONFIG, SUPERADMIN_FIELD_LABELS } from './superadmin-actions.config';

@Component({
  selector: 'app-superadmin-menu',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, JsonPipe, EditEntitiesComponent, SchedulerAdminComponent, EntityPickerComponent],
  templateUrl: './superadmin-menu.component.html',
  styleUrl: './superadmin-menu.component.scss'
})
export class SuperadminMenuComponent {
  readonly actionForm;
  activeTab: 'actions' | 'scheduler' = 'actions';
  currentAction: SuperadminAction | null = null;
  isLoading = false;
  errorMessage = '';
  successMessage = '';
  /** Things the operator should know even when the action succeeded (e.g. why a score stayed at 0). */
  warnings: string[] = [];
  result: any = null;
  /** Persisted catalogs used by the form selectors (read from the local database only). */
  private catalogs = { leagues: [] as any[], ultSeasons: [] as any[], sports: [] as any[], matchdays: [] as any[] };
  private matchesByMatchday = new Map<number, any[]>();
  catalogsLoading = false;
  catalogsLoaded = false;
  matchesLoading = false;
  pickerOptions: Record<PickerKind, PickerOption[]> = { leagueApi: [], leagueDb: [], ultSeason: [], matchday: [], match: [], sport: [] };
  readonly actionConfig = SUPERADMIN_ACTION_CONFIG;
  readonly fieldLabels = SUPERADMIN_FIELD_LABELS;

  readonly persistenceActions: SuperadminAction[] = [
    'persistPlayers', 'persistTeams', 'persistSport', 'persistLeague', 'persistUltSeason', 'persistFixture', 'persistLeagueKnockoutStage',
  ];

  readonly getAllActions: SuperadminAction[] = [
    'getAllUsers', 'getAllSports', 'getAllLeagues', 'getAllRealTeams', 'getAllRealPlayers',
    'getAllRealTeamLeagueParticipations',
    'getAllTournaments', 'getAllParticipants', 'getAllParticipantSquads', 'getAllMatchdays', 'getAllMatches',
    'getAllMatchdayMarkets', 'getAllBids', 'getAllNegotiations', 'getAllTransactions',
    'getAllPlayerPerformances', 'getAllPlayerPointsBreakdowns', 'getAllParticipantMatchdayPoints', 'getLeaguesTournamentCounts',
    'getMatchdayAutomationSchedule',
  ];

  readonly updateActions: SuperadminAction[] = [
    'rankingsByDate', 'updateTeamSquad', 'syncPlayedMatchResults', 'sumEndOfMatchdayPoints', 'settleMarketByLeague', 'translateRealPlayerPrices',
  ];

  constructor(
    private readonly fb: FormBuilder,
    private readonly apiService: ApiService,
    private readonly authService: AuthService,
    private readonly router: Router,
  ) {
    this.actionForm = this.fb.group({
      sportId: [null as number | null, [Validators.required, Validators.min(1)]],
      competitionId: [null as number | null, [Validators.required, Validators.min(1)]],
      seasonId: [null as number | null, [Validators.required, Validators.min(1)]],
      leagueId: [null as number | null, [Validators.required, Validators.min(1)]],
      leagueIdEnApi: [null as number | null, [Validators.required, Validators.min(1)]],
      idEnApi: [null as number | null, [Validators.required, Validators.min(1)]],
      country: [''],
      kncokoutStage: [false],
      competitionFormat: ['league_only', Validators.required],
      hasGroups: [false],
      hasTwoLegKnockout: [false],
      descripcion: ['Football', Validators.required],
      cupoTitular: [11, [Validators.required, Validators.min(1)]],
      cupoSuplente: [5, [Validators.required, Validators.min(0)]],
      teamIdEnApi: [0, [Validators.min(1)]],
      matchdayNumber: [1, [Validators.required, Validators.min(1)]],
      matchdayId: [null as number | null, [Validators.required, Validators.min(1)]],
      matchdayRef: [null as number | null],
      gameMatchId: [null as number | null],
      season: [''],
      limiteMin: [500000, [Validators.required]],
      limiteMax: [15000000, [Validators.required]],
    });
  }

  openAction(action: SuperadminAction): void {
    this.currentAction = action;
    this.errorMessage = '';
    this.successMessage = '';
    this.warnings = [];
    this.result = null;
    if (this.actionConfig[action].fields.some(field => PICKER_FIELDS[field])) this.loadCatalogs();
    else this.refreshPickerOptions();
  }

  // ------------------------------------------------------------ selectors

  pickerConfig(field: ActionField): PickerFieldConfig | null {
    return PICKER_FIELDS[field] ?? null;
  }

  isPickerLoading(kind: PickerKind): boolean {
    return kind === 'match' ? this.matchesLoading : this.catalogsLoading;
  }

  pickerEmptyText(kind: PickerKind): string {
    if ((kind === 'matchday' || kind === 'ultSeason') && !this.contextLeague()) return 'Elegí primero la liga';
    if (kind === 'match' && !this.contextMatchdayId()) return 'Elegí primero la fecha';
    const labels: Record<PickerKind, string> = {
      leagueApi: 'No hay ligas persistidas', leagueDb: 'No hay ligas persistidas', ultSeason: 'Esta liga no tiene ultSeason persistida',
      matchday: 'Esta liga no tiene fechas persistidas', match: 'La fecha no tiene partidos', sport: 'No hay deportes persistidos',
    };
    return labels[kind];
  }

  pickerPlaceholder(field: ActionField): string {
    return field === 'gameMatchId' ? 'Toda la fecha (sin partido)' : 'Elegí una opción';
  }

  /** Reloads the catalogs every time a form opens, so newly persisted records appear without reloading the page. */
  loadCatalogs(): void {
    this.catalogsLoading = true;
    this.refreshPickerOptions();
    forkJoin({
      leagues: this.apiService.searchLeagues(),
      ultSeasons: this.apiService.searchUltSeasons(),
      sports: this.apiService.searchSports(),
      matchdays: this.apiService.searchMatchdays(),
    }).pipe(finalize(() => { this.catalogsLoading = false; this.refreshPickerOptions(); })).subscribe({
      next: ({ leagues, ultSeasons, sports, matchdays }) => {
        this.catalogs = {
          leagues: (leagues as any)?.data ?? [], ultSeasons: (ultSeasons as any)?.data ?? [],
          sports: (sports as any)?.data ?? [], matchdays: (matchdays as any)?.data ?? [],
        };
        this.matchesByMatchday.clear();
        this.catalogsLoaded = true;
        this.loadMatchesForContext();
      },
      error: () => {
        this.errorMessage = 'No se pudieron cargar los registros de la base de datos. Podés ingresar los IDs manualmente donde esté permitido.';
      },
    });
  }

  onPicked(field: ActionField, option: PickerOption | null): void {
    const controls = this.actionForm.controls;
    if (field === 'leagueId' || field === 'competitionId' || field === 'leagueIdEnApi') {
      // Dependent selections belong to the previous league.
      controls.matchdayId.reset(); controls.matchdayRef.reset(); controls.gameMatchId.reset(); controls.seasonId.reset();
      if (this.currentFields.includes('matchdayRef')) { controls.matchdayNumber.reset(1); controls.season.reset(''); }
      this.refreshPickerOptions();
      // A league normally has a single ultSeason: preselect it.
      if (this.currentFields.includes('seasonId') && this.pickerOptions.ultSeason.length === 1) {
        controls.seasonId.setValue(Number(this.pickerOptions.ultSeason[0].value));
      }
    }
    if (field === 'matchdayRef') {
      const date = this.catalogs.matchdays.find(row => Number(row.id) === Number(option?.value));
      if (date) {
        controls.matchdayNumber.setValue(Number(date.matchdayNumber));
        controls.season.setValue(String(date.season ?? ''));
      }
    }
    if (field === 'matchdayRef' || field === 'matchdayId') {
      controls.gameMatchId.reset();
      this.loadMatchesForContext();
    }
  }

  private contextLeague(): any | null {
    const fields = this.currentFields;
    const form = this.actionForm.getRawValue();
    if (fields.includes('leagueId')) return this.catalogs.leagues.find(league => Number(league.id) === Number(form.leagueId)) ?? null;
    for (const key of ['competitionId', 'leagueIdEnApi'] as const) {
      if (fields.includes(key)) return this.catalogs.leagues.find(league => Number(league.idEnApi) === Number(form[key])) ?? null;
    }
    return null;
  }

  private contextMatchdayId(): number | null {
    const form = this.actionForm.getRawValue();
    const id = Number(this.currentFields.includes('matchdayRef') ? form.matchdayRef : form.matchdayId);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }

  private loadMatchesForContext(): void {
    const matchdayId = this.contextMatchdayId();
    if (!this.currentFields.includes('gameMatchId') || !matchdayId || this.matchesByMatchday.has(matchdayId)) {
      this.refreshPickerOptions();
      return;
    }
    this.matchesLoading = true;
    this.apiService.searchGameMatches({ matchdayId }).pipe(finalize(() => { this.matchesLoading = false; this.refreshPickerOptions(); })).subscribe({
      next: response => this.matchesByMatchday.set(matchdayId, (response as any)?.data ?? []),
      error: () => { this.errorMessage = 'No se pudieron cargar los partidos de la fecha.'; },
    });
  }

  /** Options are rebuilt only when their inputs change, never on every change-detection pass. */
  private refreshPickerOptions(): void {
    const league = this.contextLeague();
    const leagueDbId = league ? Number(league.id) : null;
    const matchdayId = this.contextMatchdayId();
    this.pickerOptions = {
      leagueApi: leagueOptions(this.catalogs.leagues, 'apiId'),
      leagueDb: leagueOptions(this.catalogs.leagues, 'dbId'),
      ultSeason: leagueDbId === null ? [] : ultSeasonOptions(this.catalogs.ultSeasons, this.catalogs.leagues, leagueDbId),
      matchday: matchdayOptions(this.catalogs.matchdays, leagueDbId),
      match: matchdayId ? matchOptions(this.matchesByMatchday.get(matchdayId) ?? []) : [],
      sport: sportOptions(this.catalogs.sports),
    };
  }

  /** Human list of the required fields that are still empty in the open form. */
  private missingRequiredFields(): string[] {
    const form = this.actionForm.getRawValue() as Record<string, unknown>;
    return this.currentFields
      .filter(field => !OPTIONAL_FIELDS.has(field) && (PICKER_FIELDS[field] || field === 'matchdayNumber'))
      .filter(field => {
        const value = Number(form[field]);
        return !Number.isSafeInteger(value) || value < 1;
      })
      .map(field => this.fieldLabels[field])
      .concat(this.currentAction === 'settleMarketByLeague' && !String(form['season'] ?? '').trim() ? [this.fieldLabels.season] : []);
  }

  get currentActionTitle(): string {
    if (!this.currentAction) return 'Configurar acción';
    return this.actionConfig[this.currentAction].title;
  }

  get currentFields(): ActionField[] {
    if (!this.currentAction) return [];
    return this.actionConfig[this.currentAction].fields;
  }

  closeModal(): void {
    this.currentAction = null;
  }

  logout(): void {
    this.authService.clearSession();
    this.router.navigate(['/logIn']);
  }

  submitAction(): void {
    if (!this.currentAction) return;
    this.errorMessage = '';
    this.successMessage = '';
    this.warnings = [];
    this.result = null;

    const form = this.actionForm.getRawValue();
    const missing = this.missingRequiredFields();
    if (missing.length) {
      this.errorMessage = `Completá: ${missing.join(', ')}.`;
      return;
    }

    if (this.currentAction === 'syncPlayedMatchResults') {
      const competitionId = Number(form.competitionId);
      if (!Number.isFinite(competitionId) || competitionId <= 0) {
        this.errorMessage = 'Ingresá un competitionId válido (> 0).';
        return;
      }
      this.runSyncPlayedResults(competitionId);
      return;
    }

    if (this.currentAction === 'persistPlayers') {
      const leagueIdEnApi = Number(form.leagueIdEnApi);
      if (!Number.isFinite(leagueIdEnApi) || leagueIdEnApi <= 0) {
        this.errorMessage = 'Ingresá un leagueIdEnApi válido (> 0).';
        return;
      }
      this.runPersistPlayersSync(leagueIdEnApi);
      return;
    }

    if (this.currentAction === 'persistFixture') {
      const competitionId = Number(form.competitionId);
      const seasonId = Number(form.seasonId);
      if (!Number.isFinite(competitionId) || competitionId <= 0) {
        this.errorMessage = 'Ingresá un competitionId válido (> 0).';
        return;
      }
      if (!Number.isFinite(seasonId) || seasonId <= 0) {
        this.errorMessage = 'Ingresá un seasonId válido (> 0).';
        return;
      }
      this.runPersistFixtureBuild(competitionId, seasonId);
      return;
    }

    if (this.currentAction === 'persistLeagueKnockoutStage') {
      const leagueIdEnApi = Number(form.leagueIdEnApi);
      if (!Number.isFinite(leagueIdEnApi) || leagueIdEnApi <= 0) {
        this.errorMessage = 'Ingresá un leagueIdEnApi válido (> 0).';
        return;
      }
      this.runPersistLeagueKnockoutStageSync(leagueIdEnApi);
      return;
    }

    if (this.currentAction === 'getPersistedFixture') {
      const leagueId = Number(form.leagueId);

      if (!Number.isFinite(leagueId) || leagueId <= 0) {
        this.errorMessage = 'Ingresá un League ID válido.';
        return;
      }

      this.closeModal();
      this.router.navigate(['/fixture'], { queryParams: { leagueId } });
      return;
    }

    if (this.currentAction === 'translateRealPlayerPrices') {
      const leagueId = Number(form.leagueId);
      if (!Number.isFinite(leagueId) || leagueId <= 0) {
        this.errorMessage = 'Ingresá un leagueId válido (> 0).';
        return;
      }
      this.runTranslatePricesSync(leagueId);
      return;
    }

    this.isLoading = true;

    const requests: Record<SuperadminAction, () => any> = {
      persistPlayers: () => this.apiService.syncPlayersByLeagueIdEnApi({ leagueIdEnApi: Number(form.leagueIdEnApi) }),
      persistTeams: () => this.apiService.syncTeamsByLeagueIdEnApi({ leagueIdEnApi: Number(form.leagueIdEnApi) }),
      persistSport: () => this.apiService.postSport({
        idEnApi: Number(form.sportId),
        descripcion: String(form.descripcion),
        cupoTitular: Number(form.cupoTitular),
        cupoSuplente: Number(form.cupoSuplente),
      }),
      persistLeague: () => this.apiService.syncLeagueByIdEnApi({
        // Si country queda vacío, el backend usa lookup directo por tournament/idEnApi.
        country: String(form.country ?? '').trim() || null,
        kncokoutStage: Boolean(form.kncokoutStage),
        competitionFormat: String(form.competitionFormat ?? 'league_only') as 'league_only' | 'knockout_only' | 'mixed',
        hasGroups: Boolean(form.hasGroups),
        hasTwoLegKnockout: Boolean(form.hasTwoLegKnockout),
        idEnApi: Number(form.idEnApi),
        limiteMin: Number.isFinite(Number(form.limiteMin)) ? Number(form.limiteMin) : null,
        limiteMax: Number.isFinite(Number(form.limiteMax)) ? Number(form.limiteMax) : null,
      }),
      persistUltSeason: () => this.apiService.syncUltSeasonByLeagueIdEnApi({ leagueIdEnApi: Number(form.leagueIdEnApi) }),
      persistFixture: () => this.apiService.postExternalFixtureBuildCompetition({
        competitionId: Number(form.competitionId),
        seasonId: Number(form.seasonId),
      }),
      persistLeagueKnockoutStage: () => this.apiService.syncLeagueKnockoutStageByLeagueIdEnApi({
        leagueIdEnApi: Number(form.leagueIdEnApi),
      }),
      getPersistedFixture: () => this.apiService.searchExternalLocalPersistedFixture({ leagueId: Number(form.leagueId) }),
      getAllUsers: () => this.apiService.searchUsers(),
      getAllSports: () => this.apiService.searchSports(),
      getAllLeagues: () => this.apiService.searchLeagues(),
      getAllRealTeams: () => this.apiService.searchRealTeams(),
      getAllRealTeamLeagueParticipations: () => this.apiService.searchRealTeamLeagueParticipations(),
      getAllRealPlayers: () => this.apiService.searchRealPlayers(),
      getAllTournaments: () => this.apiService.searchTournaments(),
      getAllParticipants: () => this.apiService.searchParticipants(),
      getAllParticipantSquads: () => this.apiService.searchParticipantSquads(),
      getAllMatchdays: () => this.apiService.searchMatchdays(),
      getAllMatches: () => this.apiService.searchGameMatches(),
      getAllMatchdayMarkets: () => this.apiService.searchMatchdayMarkets(),
      getAllBids: () => this.apiService.searchBids(),
      getAllNegotiations: () => this.apiService.searchNegotiations(),
      getAllTransactions: () => this.apiService.searchTransactions(),
      getAllPlayerPerformances: () => this.apiService.searchPlayerPerformances(),
      getAllPlayerPointsBreakdowns: () => this.apiService.searchPlayerPointsBreakdowns(),
      getAllParticipantMatchdayPoints: () => this.apiService.searchParticipantMatchdayPoints(),
      getMatchdayAutomationSchedule: () => this.apiService.getTournamentMatchdayAutomationSchedule(),
      getLeaguesTournamentCounts: () => forkJoin({
        leaguesResponse: this.apiService.searchLeagues(),
        tournamentsResponse: this.apiService.searchTournaments(),
      }).pipe(
        map(({ leaguesResponse, tournamentsResponse }) => {
          const leagues = Array.isArray((leaguesResponse as any)?.data) ? (leaguesResponse as any).data : [];
          const tournaments = Array.isArray((tournamentsResponse as any)?.data) ? (tournamentsResponse as any).data : [];

          const tournamentCountByLeagueId = tournaments.reduce((acc: Map<number, number>, tournament: any) => {
            const leagueId = Number(tournament?.league?.id ?? tournament?.league);
            if (!Number.isFinite(leagueId) || leagueId <= 0) {
              return acc;
            }
            acc.set(leagueId, Number(acc.get(leagueId) ?? 0) + 1);
            return acc;
          }, new Map<number, number>());

          return {
            message: 'leagues persistidas con cantidad de tournaments',
            data: leagues.map((league: any) => {
              const leagueId = Number(league?.id);
              return {
                leagueId,
                leagueName: String(league?.name ?? '-'),
                idEnApi: Number(league?.idEnApi ?? 0),
                tournamentsCount: Number(tournamentCountByLeagueId.get(leagueId) ?? 0),
              };
            }),
          };
        }),
      ),
      rankingsByDate: () => this.apiService.searchExternalRankingsWithLocalPerformances(Number(form.competitionId), Number(form.matchdayId)).pipe(
        switchMap(({ jobId }) => timer(0, 1500).pipe(
          exhaustMap(() => this.apiService.rankingsJob(jobId)),
          takeWhile(response => response.data.status === 'running', true),
          timeout({ first: 20000 }),
          map(response => {
            if (response.data.status === 'failed') throw new Error(response.data.error ?? 'Falló la recuperación de notas.');
            return response;
          }),
        )),
      ),
      updateTeamSquad: () => this.apiService.syncPlayersByLeagueIdEnApi({ leagueId: Number(form.leagueId) }),
      syncPlayedMatchResults: () => this.apiService.postExternalSyncPlayedResults({ competitionId: Number(form.competitionId) }),
      sumEndOfMatchdayPoints: () => this.apiService.postTournamentSumEndOfMatchdayPoints({
        leagueId: Number(form.leagueId),
        matchdayNumber: Number(form.matchdayNumber),
        season: String(form.season ?? '').trim() || undefined,
        gameMatchId: Number(form.gameMatchId) > 0 ? Number(form.gameMatchId) : undefined,
      }),
      settleMarketByLeague: () => this.apiService.postTournamentSettleMarketAndRefreshByLeague({ leagueId: Number(form.leagueId), matchdayNumber: Number(form.matchdayNumber), season: String(form.season ?? '').trim() }),
      translateRealPlayerPrices: () => this.apiService.postRealPlayerTranslatePricesByLeague({
        leagueId: Number(form.leagueId),
      }),
    };

    const action = this.currentAction;
    requests[action]().pipe(finalize(() => this.isLoading = false)).subscribe({
      next: (response: any) => {
        if (action === 'rankingsByDate' && response.data.status === 'running') return;
        this.result = response;
        this.describeResult(action, response);
      },
      error: (error: any) => {
        this.errorMessage = error?.error?.message ?? error?.message ?? 'No se pudo ejecutar la operación.';
      }
    });
  }

  /** Turns each action's response into what actually happened, instead of a generic success. */
  private describeResult(action: SuperadminAction, response: any): void {
    const data = response?.data;
    if (action === 'rankingsByDate') {
      const r = data?.result;
      this.successMessage = r
        ? `Notas guardadas: ${r.createdPerformances} nuevas y ${r.updatedPerformances} actualizadas, de ${r.processedPlayers} jugador(es) en ${r.processedMatches} partido(s).`
        : 'Notas recuperadas.';
      if (r?.missingLocalPlayers) this.warnings.push(`${r.missingLocalPlayers} jugador(es) con nota no están persistidos (nadie los tiene en su plantel). Si son nuevos, ejecutá "Persistir jugadores".`);
      this.warnings.push('Las notas todavía no suman puntos: ejecutá "Suma puntos de fin de fecha".');
      return;
    }
    if (action === 'sumEndOfMatchdayPoints') {
      const tournaments: any[] = data?.tournaments ?? [];
      const lines = tournaments.map(t => `${t.name}: ${t.standings.map((row: any) => `${row.participant} ${row.points}`).join(', ') || 'sin participantes'}`);
      this.successMessage = `Puntos de la fecha ${data?.matchdayNumber} (temp. ${data?.season}) recalculados con ${data?.ratings ?? 0} nota(s). ${lines.join(' · ')}`;
      this.warnings = [...(data?.warnings ?? [])];
      return;
    }
    if (action === 'settleMarketByLeague') {
      if (data?.completed && !data?.alreadyCompleted) this.successMessage = response.message;
      else this.warnings = [response?.message ?? 'El cierre no se ejecutó.'];
      return;
    }
    this.successMessage = 'Operación ejecutada correctamente.';
  }

  private runSyncPlayedResults(competitionId: number): void {
    this.isLoading = true;

    this.apiService.postExternalSyncPlayedResults({ competitionId }).pipe(
      switchMap((response) => {
        const job = response?.data;
        if (!job?.jobId) {
          throw new Error('No se recibió jobId de sincronización.');
        }

        this.successMessage = 'Sincronización iniciada. Consultando progreso...';
        this.result = { ...response, polling: true };

        return interval(3000).pipe(
          switchMap(() => this.apiService.getExternalSyncPlayedResultsJob(job.jobId)),
          takeWhile((jobResponse) => {
            const status = jobResponse?.data?.status;
            return status === 'queued' || status === 'running';
          }, true),
        );
      }),
      finalize(() => {
        this.isLoading = false;
      }),
    ).subscribe({
      next: (jobResponse: { message: string; data: SyncPlayedResultsJob }) => {
        this.result = jobResponse;

        if (jobResponse.data.status === 'completed') {
          const job = jobResponse.data;
          this.successMessage = `Resultados actualizados: ${job.updatedMatches} de ${job.scannedMatches} partido(s) sin finalizar consultados.`;
          if (!job.scannedMatches) this.warnings = ['No había partidos empezados sin finalizar: nada para actualizar.'];
          if (job.errors.length) this.warnings = [...this.warnings, `${job.errors.length} partido(s) con error del proveedor: ${job.errors.slice(0, 3).map(e => e.message).join('; ')}`];
          if (job.missingPayloadData) this.warnings = [...this.warnings, `${job.missingPayloadData} partido(s) sin datos en la respuesta del proveedor.`];
          return;
        }

        if (jobResponse.data.status === 'failed') {
          this.errorMessage = jobResponse.data.lastError ?? 'La sincronización falló.';
          return;
        }

        this.successMessage = 'Sincronización en progreso...';
      },
      error: (error: any) => {
        this.errorMessage = error?.error?.message ?? 'No se pudo ejecutar la sincronización.';
      },
    });
  }

  private runPersistPlayersSync(leagueIdEnApi: number): void {
    this.isLoading = true;

    this.apiService.syncPlayersByLeagueIdEnApi({ leagueIdEnApi }).pipe(
      switchMap((response) => {
        const job = response?.data;
        if (!job?.jobId) {
          throw new Error('No se recibió jobId de sincronización de jugadores.');
        }

        this.successMessage = 'Sincronización de jugadores iniciada. Consultando progreso...';
        this.result = { ...response, polling: true };

        return interval(3000).pipe(
          switchMap(() => this.apiService.getSyncPlayersByLeagueJob(job.jobId)),
          takeWhile((jobResponse) => {
            const status = jobResponse?.data?.status;
            return status === 'queued' || status === 'running';
          }, true),
        );
      }),
      finalize(() => {
        this.isLoading = false;
      }),
    ).subscribe({
      next: (jobResponse: { message: string; data: SyncPlayersByLeagueJob }) => {
        this.result = jobResponse;

        if (jobResponse.data.status === 'completed') {
          this.successMessage = 'Sincronización de jugadores completada correctamente.';
          return;
        }

        if (jobResponse.data.status === 'failed') {
          this.errorMessage = jobResponse.data.lastError ?? 'La sincronización de jugadores falló.';
          return;
        }

        this.successMessage = 'Sincronización de jugadores en progreso...';
      },
      error: (error: any) => {
        this.errorMessage = error?.error?.message ?? 'No se pudo ejecutar la sincronización de jugadores.';
      },
    });
  }

  private runPersistFixtureBuild(competitionId: number, seasonId: number): void {
    this.isLoading = true;

    this.apiService.postExternalFixtureBuildCompetition({ competitionId, seasonId }).pipe(
      switchMap((response) => {
        const job = response?.data;
        if (!job?.jobId) {
          throw new Error('No se recibió jobId de persistencia de fixture.');
        }

        this.successMessage = 'Persistencia de fixture iniciada. Consultando progreso...';
        this.result = { ...response, polling: true };

        return interval(3000).pipe(
          switchMap(() => this.apiService.getExternalFixtureBuildCompetitionJob(job.jobId)),
          takeWhile((jobResponse) => {
            const status = jobResponse?.data?.status;
            return status === 'queued' || status === 'running';
          }, true),
        );
      }),
      finalize(() => {
        this.isLoading = false;
      }),
    ).subscribe({
      next: (jobResponse: { message: string; data: BuildCompetitionFixtureJob }) => {
        this.result = jobResponse;

        if (jobResponse.data.status === 'completed') {
          this.successMessage = 'Persistencia de fixture completada correctamente.';
          return;
        }

        if (jobResponse.data.status === 'failed') {
          this.errorMessage = jobResponse.data.lastError ?? 'La persistencia de fixture falló.';
          return;
        }

        this.successMessage = 'Persistencia de fixture en progreso...';
      },
      error: (error: any) => {
        this.errorMessage = error?.error?.message ?? 'No se pudo ejecutar la persistencia de fixture.';
      },
    });
  }

  private runTranslatePricesSync(leagueId: number): void {
    this.isLoading = true;

    this.apiService.postRealPlayerTranslatePricesByLeague({ leagueId }).pipe(
      switchMap((response) => {
        const job = response?.data;
        if (!job?.jobId) {
          throw new Error('No se recibió jobId de traducción de precios.');
        }

        this.successMessage = 'Traducción de precios iniciada. Consultando progreso...';
        this.result = { ...response, polling: true };

        return interval(3000).pipe(
          switchMap(() => this.apiService.getTranslatePricesByLeagueJob(job.jobId)),
          takeWhile((jobResponse) => {
            const status = jobResponse?.data?.status;
            return status === 'queued' || status === 'running';
          }, true),
        );
      }),
      finalize(() => {
        this.isLoading = false;
      }),
    ).subscribe({
      next: (jobResponse: { message: string; data: TranslatePricesJob }) => {
        this.result = jobResponse;

        if (jobResponse.data.status === 'completed') {
          const result = jobResponse.data.result;
          this.successMessage = result
            ? `Precios: ${result.translatedPlayers} nuevo(s) traducido(s), ${result.alreadyPricedPlayers ?? 0} ya tenían precio, ${result.evolvedPlayers ?? 0} actualizado(s) según sus notas.`
            : 'Precios actualizados.';
          if (result?.playersWithoutValue) this.warnings = [`${result.playersWithoutValue} jugador(es) sin valor de mercado: quedan sin precio.`];
          return;
        }

        if (jobResponse.data.status === 'failed') {
          this.errorMessage = jobResponse.data.lastError ?? 'La traducción de precios falló.';
          return;
        }

        this.successMessage = 'Traducción de precios en progreso...';
      },
      error: (error: any) => {
        this.errorMessage = error?.error?.message ?? 'No se pudo ejecutar la traducción de precios.';
      },
    });
  }

  private runPersistLeagueKnockoutStageSync(leagueIdEnApi: number): void {
    this.isLoading = true;

    this.apiService.syncLeagueKnockoutStageByLeagueIdEnApi({ leagueIdEnApi }).pipe(
      switchMap((response) => {
        const job = response?.data;
        if (!job?.jobId) {
          throw new Error('No se recibió jobId de sincronización de knockout stage.');
        }

        this.successMessage = 'Sincronización de knockout stage iniciada. Se notificará progreso cada 20 segundos.';
        this.result = { ...response, polling: true };

        return interval(20000).pipe(
          switchMap(() => this.apiService.getSyncLeagueKnockoutStageJob(job.jobId)),
          takeWhile((jobResponse) => {
            const status = jobResponse?.data?.status;
            return status === 'queued' || status === 'running';
          }, true),
        );
      }),
      finalize(() => {
        this.isLoading = false;
      }),
    ).subscribe({
      next: (jobResponse: { message: string; data: SyncLeagueKnockoutStageJob }) => {
        this.result = jobResponse;

        if (jobResponse.data.status === 'completed') {
          this.successMessage = 'Sincronización de knockout stage completada correctamente.';
          return;
        }

        if (jobResponse.data.status === 'failed') {
          this.errorMessage = jobResponse.data.lastError ?? 'La sincronización de knockout stage falló.';
          return;
        }

        this.successMessage = 'Sincronización de knockout stage en progreso (último chequeo: hace menos de 20 segundos).';
      },
      error: (error: any) => {
        this.errorMessage = error?.error?.message ?? 'No se pudo ejecutar la sincronización de knockout stage.';
      },
    });
  }
}
