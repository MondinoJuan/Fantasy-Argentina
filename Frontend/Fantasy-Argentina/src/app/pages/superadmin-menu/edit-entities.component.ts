import { CommonModule } from '@angular/common';
import { Component } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs/operators';
import { ApiService } from '../../servicios/api.service';

export const ADMIN_ENTITIES = {
  users: 'Usuarios', sports: 'Deportes', leagues: 'Ligas', 'real-teams': 'Equipos reales',
  'real-team-league-participations': 'Participaciones de equipos', 'real-players': 'Jugadores reales',
  'ult-seasons': 'Temporadas vigentes', tournaments: 'Torneos', participants: 'Participantes',
  'participant-squads': 'Planteles', matchdays: 'Fechas', matches: 'Partidos', 'matchday-markets': 'Mercados',
  'dependant-players': 'Jugadores del torneo', bids: 'Pujas', negotiations: 'Negociaciones',
  'player-clauses': 'Cláusulas', shieldings: 'Blindajes', transactions: 'Movimientos',
  'player-performances': 'Rendimientos', 'participant-matchday-points': 'Puntos por fecha',
  'player-points-breakdowns': 'Desglose de puntos',
} as const;
export type AdminEntity = keyof typeof ADMIN_ENTITIES;

@Component({
  selector: 'app-edit-entities', standalone: true, imports: [CommonModule, FormsModule],
  template: `
    <section>
      <h2>Editar o eliminar entidades</h2>
      <form (ngSubmit)="load()">
        <label>Entidad <select name="entity" [(ngModel)]="entity" (ngModelChange)="clear()" [disabled]="busy">
          <option *ngFor="let item of entities | keyvalue" [value]="item.key">{{ item.value }}</option>
        </select></label>
        <label>ID local <input name="id" type="number" min="1" step="1" [(ngModel)]="id" (ngModelChange)="clear()" [disabled]="busy"></label>
        <button type="submit" [disabled]="busy || !id">Cargar registro</button>
      </form>
      <ng-container *ngIf="record">
        <pre>{{ record | json }}</pre>
        <label>Campos a actualizar (JSON)<textarea rows="5" [(ngModel)]="patch" [disabled]="busy" spellcheck="false"></textarea></label>
        <button type="button" [disabled]="busy" (click)="save()">Guardar cambios</button>
        <button type="button" *ngIf="!confirmDelete" [disabled]="busy" (click)="confirmDelete = true">Eliminar…</button>
        <div *ngIf="confirmDelete">
          <p>Confirmá la baja de {{ entities[entity] }} #{{ id }}. Puede afectar registros relacionados.</p>
          <button type="button" [disabled]="busy" (click)="remove()">Confirmar baja</button>
          <button type="button" [disabled]="busy" (click)="confirmDelete = false">Cancelar</button>
        </div>
      </ng-container>
      <p role="alert" *ngIf="error">{{ error }}</p>
      <p role="status" *ngIf="status">{{ status }}</p>
    </section>
  `,
  styles: [`
    form, label { display: grid; gap: .5rem; }
    form { margin-block-end: 1rem; max-inline-size: 24rem; }
    pre { max-height: 16rem; overflow: auto; }
    textarea { width: 100%; max-width: 36rem; font-family: monospace; }
    button { margin: .5rem .5rem .5rem 0; width: fit-content; }
  `],
})
export class EditEntitiesComponent {
  readonly entities = ADMIN_ENTITIES;
  entity: AdminEntity = 'tournaments';
  id: number | null = null;
  record: Record<string, unknown> | null = null;
  patch = '{}';
  busy = false;
  confirmDelete = false;
  error = '';
  status = '';

  constructor(private readonly api: ApiService) {}

  clear(): void {
    this.record = null;
    this.patch = '{}';
    this.confirmDelete = false;
    this.error = this.status = '';
  }

  load(): void { this.request('GET'); }

  save(): void {
    try {
      const body: unknown = JSON.parse(this.patch);
      if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.keys(body).length) {
        this.error = 'Ingresá un objeto JSON con los campos a modificar.';
        return;
      }
      this.request('PATCH', body);
    } catch { this.error = 'Los campos deben ser JSON válido.'; }
  }

  remove(): void { if (this.confirmDelete) this.request('DELETE'); }

  private request(method: 'GET' | 'PATCH' | 'DELETE', body?: object): void {
    if (this.busy || !this.id || !Number.isSafeInteger(this.id) || this.id < 1) return;
    this.busy = true;
    this.error = this.status = '';
    this.api.manageEntity(this.entity, this.id, method, body).pipe(finalize(() => this.busy = false)).subscribe({
      next: response => {
        if (method === 'DELETE') {
          this.clear();
          this.status = 'Baja aplicada.';
        } else {
          this.record = response.data ?? this.record;
          if (method === 'PATCH') this.status = 'Cambios guardados.';
        }
      },
      error: error => { this.error = error?.error?.message ?? 'No se pudo completar la operación.'; },
    });
  }
}
