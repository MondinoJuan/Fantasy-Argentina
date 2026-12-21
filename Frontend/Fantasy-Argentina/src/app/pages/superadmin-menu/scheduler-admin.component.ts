import { CommonModule, DatePipe } from '@angular/common';
import { Component, OnDestroy, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Observable, Subscription, forkJoin, timer } from 'rxjs';
import { finalize } from 'rxjs/operators';
import { ApiService, SchedulerJob, SchedulerJobStatus, SchedulerStatus } from '../../servicios/api.service';

type PendingAction = { kind: 'run' | 'cancel' | 'process'; job?: SchedulerJob };

const STEP_LABELS: Record<SchedulerJob['step'], string> = {
  matchday_closure: 'Cierre de fecha',
  postponed_match_sum: 'Recuperación de postergado',
  postponed_recheck: 'Revisión de postergado (legado)',
};

const STATUS_LABELS: Record<SchedulerJobStatus, string> = {
  pending: 'Pendiente', running: 'En ejecución', completed: 'Completado', failed: 'Con error', cancelled: 'Cancelado',
};

@Component({
  selector: 'app-scheduler-admin',
  standalone: true,
  imports: [CommonModule, FormsModule, DatePipe],
  templateUrl: './scheduler-admin.component.html',
  styleUrl: './scheduler-admin.component.scss',
})
export class SchedulerAdminComponent implements OnInit, OnDestroy {
  readonly stepLabels = STEP_LABELS;
  readonly statusLabels = STATUS_LABELS;
  readonly statusOptions = Object.keys(STATUS_LABELS) as SchedulerJobStatus[];
  readonly stepOptions = Object.keys(STEP_LABELS) as SchedulerJob['step'][];
  readonly pageSize = 25;

  status: SchedulerStatus | null = null;
  jobs: SchedulerJob[] = [];
  total = 0;
  offset = 0;
  filterStatus: SchedulerJobStatus | '' = '';
  filterStep: SchedulerJob['step'] | '' = '';
  filterLeagueId: number | null = null;
  autoRefresh = true;

  loading = false;
  busy = false;
  errorMessage = '';
  successMessage = '';
  lastResult: unknown = null;
  pending: PendingAction | null = null;
  expandedErrors = new Set<number>();
  rescheduling: { id: number; value: string } | null = null;

  private refreshSubscription?: Subscription;

  constructor(private readonly apiService: ApiService) {}

  ngOnInit(): void {
    this.load();
    // Refreshes state while the tab is open, without overlapping an action in progress.
    this.refreshSubscription = timer(30_000, 30_000).subscribe(() => {
      if (this.autoRefresh && !this.busy && !this.loading && !this.rescheduling && !this.pending) this.load(true);
    });
  }

  ngOnDestroy(): void {
    this.refreshSubscription?.unsubscribe();
  }

  load(silent = false): void {
    if (!silent) this.loading = true;
    forkJoin({
      status: this.apiService.getSchedulerStatus(),
      jobs: this.apiService.getSchedulerJobs({
        status: this.filterStatus || undefined, step: this.filterStep || undefined,
        leagueId: this.filterLeagueId, limit: this.pageSize, offset: this.offset,
      }),
    }).pipe(finalize(() => this.loading = false)).subscribe({
      next: ({ status, jobs }) => {
        this.status = status.data;
        this.jobs = jobs.data.jobs;
        this.total = jobs.data.total;
        if (!silent) this.errorMessage = '';
      },
      error: (error) => { this.errorMessage = this.messageFrom(error, 'No se pudo cargar el estado del scheduler.'); },
    });
  }

  applyFilters(): void {
    this.offset = 0;
    this.load();
  }

  clearFilters(): void {
    this.filterStatus = ''; this.filterStep = ''; this.filterLeagueId = null;
    this.applyFilters();
  }

  showStatus(status: SchedulerJobStatus): void {
    this.filterStatus = status;
    this.applyFilters();
  }

  page(direction: 1 | -1): void {
    this.offset = Math.max(0, this.offset + direction * this.pageSize);
    this.load();
  }

  get pageLabel(): string {
    if (!this.total) return 'Sin resultados';
    return `${this.offset + 1}–${Math.min(this.offset + this.pageSize, this.total)} de ${this.total}`;
  }

  get schedulerState(): { label: string; tone: 'ok' | 'warn' | 'danger' } {
    const runtime = this.status?.runtime;
    if (!runtime) return { label: '—', tone: 'warn' };
    if (!runtime.enabled) return { label: 'Deshabilitado por configuración', tone: 'danger' };
    if (!runtime.started) return { label: 'Sin iniciar', tone: 'danger' };
    if (runtime.paused) return { label: 'En pausa', tone: 'warn' };
    if (runtime.processing) return { label: 'Procesando', tone: 'ok' };
    return { label: 'Activo', tone: 'ok' };
  }

  // ------------------------------------------------------------ scheduler-wide actions

  togglePause(): void {
    if (!this.status) return;
    const pause = !this.status.runtime.paused;
    this.execute(this.apiService.setSchedulerPaused(pause), pause
      ? 'Scheduler en pausa. Los trabajos no se ejecutan solos hasta reanudarlo (o reiniciar el servidor).'
      : 'Scheduler reanudado.');
  }

  seedNow(): void {
    this.execute(this.apiService.runSchedulerSeed(), 'Planificación recalculada desde el fixture local y mercados revisados.');
  }

  ensureMarkets(): void {
    this.execute(this.apiService.ensureSchedulerMarkets(this.filterLeagueId), 'Mercados revisados.');
  }

  confirmProcess(): void {
    this.pending = { kind: 'process' };
  }

  // ------------------------------------------------------------ per-job actions

  confirmRun(job: SchedulerJob): void { this.pending = { kind: 'run', job }; }
  confirmCancel(job: SchedulerJob): void { this.pending = { kind: 'cancel', job }; }
  closeConfirmation(): void { this.pending = null; }

  acceptConfirmation(): void {
    const action = this.pending;
    this.pending = null;
    if (!action) return;
    if (action.kind === 'process') {
      this.execute(this.apiService.runSchedulerDueJobs(), 'Trabajos vencidos procesados.');
    } else if (action.kind === 'run' && action.job) {
      this.execute(this.apiService.runSchedulerJob(action.job.id), `Trabajo #${action.job.id} ejecutado.`);
    } else if (action.kind === 'cancel' && action.job) {
      this.execute(this.apiService.cancelSchedulerJob(action.job.id), `Trabajo #${action.job.id} cancelado.`);
    }
  }

  reactivate(job: SchedulerJob): void {
    this.execute(this.apiService.reactivateSchedulerJob(job.id), `Trabajo #${job.id} reactivado.`);
  }

  startReschedule(job: SchedulerJob): void {
    this.rescheduling = { id: job.id, value: this.toLocalInput(new Date(job.runAt)) };
  }

  cancelReschedule(): void { this.rescheduling = null; }

  saveReschedule(): void {
    if (!this.rescheduling) return;
    const date = new Date(this.rescheduling.value);
    if (Number.isNaN(date.getTime())) { this.errorMessage = 'Ingresá una fecha y hora válidas.'; return; }
    const id = this.rescheduling.id;
    this.rescheduling = null;
    this.execute(this.apiService.rescheduleSchedulerJob(id, date.toISOString()), `Trabajo #${id} reprogramado.`);
  }

  toggleError(id: number): void {
    if (this.expandedErrors.has(id)) this.expandedErrors.delete(id); else this.expandedErrors.add(id);
  }

  canManage(job: SchedulerJob): boolean { return job.status === 'pending' || job.status === 'failed'; }

  isOverdue(job: SchedulerJob): boolean {
    return this.canManage(job) && new Date(job.runAt).getTime() <= Date.now();
  }

  relative(value: string | null | undefined): string {
    if (!value) return '';
    const diff = new Date(value).getTime() - Date.now();
    const minutes = Math.round(Math.abs(diff) / 60_000);
    const text = minutes < 60 ? `${minutes} min`
      : minutes < 48 * 60 ? `${Math.round(minutes / 60)} h`
        : `${Math.round(minutes / 1440)} días`;
    return diff >= 0 ? `en ${text}` : `hace ${text}`;
  }

  minutes(ms: number | undefined): string {
    return ms ? `${Math.round(ms / 60_000)} min` : '—';
  }

  jobTarget(job: SchedulerJob): string {
    const parts: string[] = [];
    if (job.matchday) parts.push(`Fecha ${job.matchday.matchdayNumber ?? '?'} · Temp. ${job.matchday.season ?? '?'}`);
    if (job.match) parts.push(`${job.match.homeTeam ?? '?'} vs ${job.match.awayTeam ?? '?'}`);
    return parts.join(' — ') || '—';
  }

  get confirmationText(): { title: string; body: string; accept: string } {
    const action = this.pending;
    if (action?.kind === 'process') return {
      title: 'Procesar trabajos vencidos',
      body: 'Ejecuta ahora todos los trabajos cuya hora ya pasó, aunque el scheduler esté en pausa. Puede consultar a SportsApiPro y liquidar fechas (pujas, puntos y premios).',
      accept: 'Procesar ahora',
    };
    if (action?.kind === 'run' && action.job) return {
      title: `Ejecutar trabajo #${action.job.id}`,
      body: action.job.step === 'matchday_closure'
        ? 'Consulta el estado de los partidos y, si la fecha terminó, liquida pujas, calcula puntos, publica el mercado siguiente y paga premios. Si algún partido sigue en juego, se reprograma solo.'
        : 'Consulta el partido recuperado y recalcula la fecha sin volver a pagar premios.',
      accept: 'Ejecutar ahora',
    };
    if (action?.kind === 'cancel' && action.job) return {
      title: `Cancelar trabajo #${action.job.id}`,
      body: action.job.step === 'matchday_closure'
        ? 'Mientras esté cancelado, esta fecha no se cierra: no se liquidan pujas, no se calculan puntos, no se publica el mercado siguiente ni se pagan premios. Podés reactivarlo después.'
        : 'El partido recuperado no se sumará a la fecha hasta que reactives el trabajo.',
      accept: 'Cancelar trabajo',
    };
    return { title: '', body: '', accept: '' };
  }

  private execute(request: Observable<{ data?: unknown }>, success: string): void {
    this.busy = true;
    this.errorMessage = '';
    this.successMessage = '';
    request.pipe(finalize(() => { this.busy = false; this.load(true); })).subscribe({
      next: (response) => {
        this.successMessage = success;
        this.lastResult = response?.data ?? null;
      },
      error: (error: any) => { this.errorMessage = this.messageFrom(error, 'La acción no se pudo completar.'); },
    });
  }

  private messageFrom(error: any, fallback: string): string {
    if (error?.status === 403) return 'Solo el superadministrador puede gestionar el scheduler.';
    return error?.error?.message ? `${fallback} ${error.error.message}` : fallback;
  }

  private toLocalInput(date: Date): string {
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }
}
