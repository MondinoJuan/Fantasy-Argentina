import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, OnChanges, Output, SimpleChanges, forwardRef } from '@angular/core';
import { ControlValueAccessor, FormsModule, NG_VALUE_ACCESSOR } from '@angular/forms';

/** One persisted record, shown as: description · ID in the database · ID in SportsApiPro. */
export interface PickerOption {
  /** Value written to the form control (the database id or the API id, depending on the field). */
  value: number | string;
  label: string;
  dbId: number | null;
  apiId: number | string | null;
  /** Extra text that also matches the search (country, season, teams...). */
  hint?: string;
}

let nextPickerId = 0;

@Component({
  selector: 'app-entity-picker',
  standalone: true,
  imports: [CommonModule, FormsModule],
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => EntityPickerComponent), multi: true }],
  template: `
    <div class="picker">
      <input *ngIf="!manual && options.length > searchThreshold" class="search" type="search" [id]="id + '-search'"
        [(ngModel)]="query" (ngModelChange)="onQuery()" [disabled]="disabled" [attr.aria-label]="'Buscar ' + (label || 'registro')"
        placeholder="Buscar por nombre, ID en BdD o ID en API" autocomplete="off">

      <select *ngIf="!manual" [id]="id" [ngModel]="selectedKey" (ngModelChange)="onSelect($event)" [disabled]="disabled || loading"
        [attr.aria-label]="label || null" [attr.aria-describedby]="id + '-detail'">
        <option [ngValue]="null">{{ loading ? 'Cargando…' : (options.length ? placeholder : emptyText) }}</option>
        <option *ngFor="let option of visibleOptions; trackBy: trackOption" [ngValue]="key(option.value)">{{ optionText(option) }}</option>
        <option *ngIf="selectedOutsideFilter as current" [ngValue]="key(current.value)">{{ optionText(current) }}</option>
      </select>

      <input *ngIf="manual" [id]="id" type="number" min="1" step="1" [ngModel]="value" (ngModelChange)="onManual($event)"
        [disabled]="disabled" [attr.aria-label]="(label || 'ID') + ' (manual)'" [placeholder]="manualPlaceholder">

      <p class="detail" [id]="id + '-detail'" aria-live="polite">
        <ng-container *ngIf="!manual && selected as s">
          <span class="chip"><strong>{{ s.label }}</strong></span>
          <span class="chip">ID BdD: {{ s.dbId ?? '—' }}</span>
          <span class="chip">ID API: {{ s.apiId ?? '—' }}</span>
        </ng-container>
        <span *ngIf="!manual && !selected && query && !visibleOptions.length" class="muted">Sin coincidencias para “{{ query }}”.</span>
        <span *ngIf="manual" class="muted">{{ manualHint }}</span>
      </p>

      <button *ngIf="allowManual" type="button" class="link" (click)="toggleManual()" [disabled]="disabled">
        {{ manual ? 'Elegir de la base de datos' : 'No está en la lista: ingresar ID manualmente' }}
      </button>
    </div>
  `,
  styles: [`
    :host { display: block; }
    .picker { display: grid; gap: 0.3rem; }
    .search, select, input {
      border: 1px solid var(--border); background: var(--input-bg); border-radius: 10px;
      color: var(--text-1); padding: 0.55rem 0.7rem; font: inherit; width: 100%; box-sizing: border-box;
    }
    .detail { display: flex; flex-wrap: wrap; gap: 0.3rem; margin: 0; min-height: 1.2rem; font-size: 0.85rem; font-weight: 500; }
    .chip { background: var(--surface-3); color: var(--text-1); border-radius: 999px; padding: 0.1rem 0.55rem; }
    .muted { color: var(--text-2); }
    .link {
      justify-self: start; background: none; border: 0; padding: 0; color: var(--accent);
      font-weight: 700; text-decoration: underline; cursor: pointer; font-size: 0.85rem;
    }
    .link:disabled { opacity: 0.55; cursor: not-allowed; }
  `],
})
export class EntityPickerComponent implements ControlValueAccessor, OnChanges {
  @Input() options: PickerOption[] = [];
  @Input() label = '';
  @Input() placeholder = 'Elegí un registro';
  @Input() emptyText = 'No hay registros persistidos';
  @Input() loading = false;
  @Input() allowManual = false;
  /** Start in manual mode (e.g. registering something that is not persisted yet). */
  @Input() startManual = false;
  @Input() manualPlaceholder = 'ID';
  @Input() manualHint = 'Ingresá el ID tal como figura en el origen.';
  @Input() searchThreshold = 6;
  @Output() picked = new EventEmitter<PickerOption | null>();

  readonly id = `entity-picker-${++nextPickerId}`;
  value: number | string | null = null;
  query = '';
  manual = false;
  disabled = false;
  visibleOptions: PickerOption[] = [];
  private manualTouched = false;
  private onChange: (value: number | string | null) => void = () => {};
  private onTouched: () => void = () => {};

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['startManual'] && !this.manualTouched) this.manual = this.startManual;
    if (changes['options']) {
      this.filter();
      // A value typed by hand that matches a persisted record switches back to the list.
      if (this.manual && !this.manualTouched && this.findOption(this.value)) this.manual = false;
      // A value that is not in the list (yet) is kept visible in manual mode instead of being silently dropped.
      if (!this.manual && this.value !== null && !this.loading && this.options.length && !this.findOption(this.value) && this.allowManual) this.manual = true;
    }
  }

  get selected(): PickerOption | null { return this.findOption(this.value); }
  get selectedKey(): string | null { return this.value === null ? null : this.key(this.value); }
  get selectedOutsideFilter(): PickerOption | null {
    const current = this.selected;
    return current && !this.visibleOptions.includes(current) ? current : null;
  }

  key(value: number | string): string { return String(value); }
  trackOption = (_: number, option: PickerOption) => this.key(option.value);

  optionText(option: PickerOption): string {
    return `${option.label} — BdD #${option.dbId ?? '—'} · API #${option.apiId ?? '—'}`;
  }

  onQuery(): void { this.filter(); }

  onSelect(key: string | null): void {
    const option = key === null ? null : this.options.find(item => this.key(item.value) === key) ?? null;
    this.setValue(option ? option.value : null);
    this.picked.emit(option);
  }

  onManual(raw: unknown): void {
    const parsed = Number(raw);
    this.setValue(raw === null || raw === '' || !Number.isFinite(parsed) ? null : parsed);
    this.picked.emit(this.selected);
  }

  toggleManual(): void {
    this.manual = !this.manual;
    this.manualTouched = true;
    if (!this.manual && !this.selected) {
      this.setValue(null);
      this.picked.emit(null);
    }
  }

  writeValue(value: number | string | null): void {
    this.value = value === undefined || value === '' ? null : value;
    if (!this.manual && this.value !== null && this.options.length && !this.findOption(this.value) && this.allowManual) this.manual = true;
  }
  registerOnChange(fn: (value: number | string | null) => void): void { this.onChange = fn; }
  registerOnTouched(fn: () => void): void { this.onTouched = fn; }
  setDisabledState(disabled: boolean): void { this.disabled = disabled; }

  private setValue(value: number | string | null): void {
    this.value = value;
    this.onChange(value);
    this.onTouched();
  }

  private findOption(value: number | string | null): PickerOption | null {
    if (value === null) return null;
    return this.options.find(option => this.key(option.value) === this.key(value)) ?? null;
  }

  private filter(): void {
    const term = this.query.trim().toLocaleLowerCase();
    this.visibleOptions = !term ? this.options : this.options.filter(option =>
      [option.label, option.hint, option.dbId, option.apiId].some(part => part !== null && part !== undefined
        && String(part).toLocaleLowerCase().includes(term)));
  }
}
