import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';

import { errorText } from '@core/api';
import { AutoSync } from '@core/auto-sync';
import { SERVER_EDITION } from '@core/edition';
import { Google } from '@core/google/google';
import type { SheetWithRows } from '@core/models';
import { Toasts } from '@core/toast';
import { Icon } from '@shared/ui/icon';
import { todayIso } from '@shared/sheet/columns';
import { needsYou, recordsLine, type MostlyColumn } from './mac-attention-model';
import { addDays, dayIndex } from './mac-days-model';

/** What a person took off the list, per MAC: the table, and what was missing in it then (so a change brings it back). */
const key = (macId: number) => `ukmac.attention.${macId}`;

function read(macId: number): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(key(macId)) ?? '{}') ?? {};
  } catch {
    return {};
  }
}

/** How many days back a table's line shows which days it dates something on. */
const DAYS = 30;

/**
 * Under the dashboard's map: on the left, how this MAC's tables are connected to their Google Sheets (a line a table: its tab and
 * rows, which of the last 30 days it dates something on, when it was read); on the right, what still needs filling in (a box for each
 * table: how full it is, a column with nothing entered by its name alone, a partly filled one with how many records lack it), each box
 * taken off with its ✕.
 */
@Component({
  selector: 'app-mac-attention',
  imports: [Icon, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="pair" [class.is-single]="serverEdition">
      <!-- How the tables read their Google Sheets: not in the server version. -->
      @if (!serverEdition) {
      <section class="card box sheets-box" aria-labelledby="att-sheets">
        <header class="head">
          <h2 class="card-title" id="att-sheets">Google Sheets</h2>
          <span class="count-chip" [title]="connected().length + ' of ' + sheets().length + ' tables read a Google Sheet'">{{ connected().length }}/{{ sheets().length }}</span>
          <span class="grow"></span>
          @if (connected().length && signedIn()) {
            <!-- Every table here, each Google Sheet downloaded and opened once however many of them read it. -->
            <button
              type="button"
              class="pill-btn sync-all"
              [class.is-busy]="run()"
              [disabled]="run() !== null || reading()"
              [attr.aria-busy]="run() !== null"
              title="Read every table here from its Google Sheet again (a sheet several tables read is downloaded once)"
              (click)="syncAll()"
            >
              @if (run(); as now) {
                <span class="spinner-sm"></span> {{ now.done + 1 > now.ids.length ? now.ids.length : now.done + 1 }}/{{ now.ids.length }}
                <span class="sync-bar" aria-hidden="true"><span [style.width.%]="(now.done / now.ids.length) * 100"></span></span>
              } @else {
                <app-icon name="refresh" [size]="13" /> Sync all
              }
            </button>
          }
          <a class="pill-btn" [routerLink]="['/mac', macId(), 'google']">Manage <app-icon name="arrow-right" [size]="12" /></a>
        </header>
        @if (connected().length) {
          @if (oneSpreadsheet(); as one) {
            <p class="from"><span class="eyebrow">Read from</span> <b>{{ one }}</b></p>
          }
          <!-- A line a table: its name, the tab and rows under it, which of the last 30 days it dates something on, when it was read. -->
          <div class="list" role="table" [attr.aria-label]="'Tables read from Google Sheets'">
            <div class="list-head" role="row">
              <span role="columnheader">Table</span>
              <span role="columnheader" class="c-days">Last 30 days</span>
              <span role="columnheader" class="c-read">Read</span>
            </div>
            @for (item of connected(); track item.sheetId) {
              <div class="row" role="row">
                <span class="who" role="cell">
                  <a class="name" [routerLink]="['/mac', macId(), 'table', item.sheetId]" [title]="'Open ' + item.title">{{ item.title }}</a>
                  <!-- Its rows, then the tab it reads when that isn't named as the table is (and the spreadsheet when they aren't all one). -->
                  <span class="sub" [title]="'Tab ' + item.tab + ' of ' + item.spreadsheet">{{ item.rows.toLocaleString('en-US') }} {{ item.rows === 1 ? 'row' : 'rows' }}@if (tabSays(item)) { · {{ tabSays(item) }}}</span>
                </span>
                <span class="c-days" role="cell">
                  @if (activity().get(item.sheetId); as days) {
                    <span class="strip" [title]="days.title">
                      @for (on of days.on; track $index) {
                        <i [class.on]="on"></i>
                      }
                    </span>
                  } @else {
                    <span class="no-dates" title="This table has no date column">no dates</span>
                  }
                </span>
                <span class="c-read" role="cell">
                  <span class="state" [class]="item.syncing ? 'busy' : item.state" [title]="stateWords[item.state]">
                    @if (item.syncing) {
                      <span class="spinner-sm" aria-hidden="true"></span> Reading
                    } @else {
                      <i class="ring" aria-hidden="true"></i> {{ item.waiting ? 'Waiting' : item.ago }}
                    }
                  </span>
                  @if (signedIn() && !item.syncing) {
                    <!-- This table alone: only its tab is read. -->
                    <button
                      type="button"
                      class="icon-btn is-quiet is-sm sync"
                      [disabled]="run() !== null || item.held"
                      [title]="item.held ? 'Close the sheet view of ' + item.title + ' to sync it' : 'Sync ' + item.title + ' only'"
                      [attr.aria-label]="'Sync ' + item.title"
                      (click)="syncOne(item.sheetId)"
                    >
                      <app-icon name="refresh" [size]="13" />
                    </button>
                  }
                </span>
              </div>
            }
          </div>
        } @else {
          <p class="none">No table of this MAC reads a Google Sheet yet.</p>
        }
        @if (unconnected().length) {
          <p class="foot" [title]="unconnected().join(', ')"><span class="eyebrow">Not connected · {{ unconnected().length }}</span> {{ unconnected().join(', ') }}</p>
        }
      </section>
      }

      <section class="card box needs-box" aria-labelledby="att-needs">
        <header class="head">
          <h2 class="card-title" id="att-needs">Needs you</h2>
          @if (needs().length) {
            <span class="count-chip warn">{{ needs().length }}</span>
          }
          <span class="grow"></span>
          @if (hidden()) {
            <button type="button" class="pill-btn" (click)="restore()">Show {{ hidden() }} hidden</button>
          }
        </header>
        @if (needs().length) {
          <div class="needs-wrap">
            <ul class="needs">
              @for (need of needs(); track need.sheetId) {
                <li class="need">
                  <div class="need-top">
                    <span class="tag"><app-icon [name]="need.icon || 'table'" [size]="12" /> {{ need.filled }}% filled</span>
                    <span class="meter" [class.low]="need.filled < 80" role="img" [attr.aria-label]="need.filled + '% filled in'"><i [style.width.%]="need.filled"></i></span>
                    <span class="grow"></span>
                    <button type="button" class="icon-btn is-quiet is-sm" [title]="'Take ' + need.title + ' off this list'" [attr.aria-label]="'Take ' + need.title + ' off this list'" (click)="dismiss(need.sheetId, need.signature)"><app-icon name="x" [size]="13" /></button>
                  </div>
                  <a class="need-title" [routerLink]="['/mac', macId(), 'table', need.sheetId]" [title]="'Open ' + need.title">{{ need.title }}</a>
                  @if (need.emptyColumns.length) {
                    <p class="what" [title]="need.emptyColumns.join(', ')"><b class="bad">Nothing entered</b> {{ need.emptyColumns.join(', ') }}@if (need.moreEmpty) { +{{ need.moreEmpty }}}</p>
                  }
                  @if (need.mostly.length) {
                    <!-- Most records lack it: the column is what's missing, so it's named alone. -->
                    <p class="what" [title]="countsOf(need.mostly)"><b class="warn">Mostly missing</b> {{ namesOf(need.mostly) }}@if (need.moreMostly) { +{{ need.moreMostly }}}</p>
                  }
                  @for (column of need.partly; track column.key) {
                    <!-- Opens the table on just the rows missing it, the column lit. -->
                    <a
                      class="col-line"
                      [routerLink]="['/mac', macId(), 'table', need.sheetId]"
                      [queryParams]="{ column: column.key, gap: column.key }"
                      [title]="'Show the ' + column.missing + ' rows of ' + need.title + ' missing ' + column.name + (column.records.length ? ': ' + line(column.records, column.more) : '')"
                    >
                      <span class="col">{{ column.name }}</span>
                      <span class="mini" aria-hidden="true"><i [style.width.%]="(column.missing / column.total) * 100"></i></span>
                      <span class="count">{{ column.missing }}/{{ column.total }}</span>
                    </a>
                  }
                  <div class="actions">
                    @if (need.partly.length) {
                      <a class="dark-btn" [routerLink]="['/mac', macId(), 'table', need.sheetId]" [queryParams]="{ column: need.partly[0].key, gap: need.partly[0].key }">Show missing <app-icon name="arrow-right" [size]="12" /></a>
                    } @else {
                      <a class="dark-btn" [routerLink]="['/mac', macId(), 'data-check']">Show missing <app-icon name="arrow-right" [size]="12" /></a>
                    }
                    @if (need.moreColumns || need.moreMostly || need.moreEmpty) {
                      <a class="light-btn" [routerLink]="['/mac', macId(), 'data-check']" title="Every column of it with something missing, in the Data Check">{{ need.emptyColumns.length + need.moreEmpty + need.mostly.length + need.moreMostly + need.partly.length + need.moreColumns }} columns missing</a>
                    }
                  </div>
                </li>
              }
            </ul>
          </div>
          <p class="foot"><span class="eyebrow">{{ averageFilled() }}% filled on average</span> <a class="foot-link" [routerLink]="['/mac', macId(), 'data-check']">Data Check <app-icon name="arrow-right" [size]="11" /></a></p>
        } @else {
          <p class="none"><app-icon name="check" [size]="15" /> {{ hidden() ? 'Nothing else is missing.' : 'Everything that is typed in is filled in.' }}</p>
        }
      </section>
    </div>
  `,
  styles: `
    :host { display: block; }
    .pair { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px; align-items: stretch; }
    .pair.is-single { grid-template-columns: minmax(0, 1fr); }
    .pair.is-single .needs-wrap { min-height: 0; }
    .pair.is-single .needs { position: static; max-height: 520px; }
    .box { padding: 16px 18px; display: flex; flex-direction: column; gap: 12px; min-width: 0; }
    .head { display: flex; align-items: center; gap: 8px; min-height: 32px; }
    .head .card-title { white-space: nowrap; }
    .grow { flex: 1; }
    .none { margin: 0; display: flex; align-items: center; gap: 8px; font-size: 0.875rem; color: var(--text-muted); }
    .eyebrow { font-family: var(--mono); font-size: 0.625rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--text-muted); }

    /* Small controls, as the timeline's: a mono count, rounded light buttons, a dark one for what to do next. */
    .count-chip {
      display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: 6px; background: var(--fill);
      font-family: var(--mono); font-size: 0.6875rem; font-weight: 700; color: var(--text-muted); font-variant-numeric: tabular-nums;
    }
    .count-chip.warn { background: color-mix(in srgb, var(--warning) 14%, transparent); color: var(--warning); }
    .pill-btn, .light-btn {
      position: relative; overflow: hidden; display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 11px; border-radius: 999px;
      border: var(--hairline) solid var(--border); background: var(--surface-solid); font: inherit; font-size: 0.75rem; font-weight: 600;
      color: var(--text); text-decoration: none; white-space: nowrap; cursor: pointer; transition: border-color 0.15s;
    }
    .pill-btn:hover:not(:disabled), .light-btn:hover { border-color: var(--text-muted); }
    .pill-btn:disabled { opacity: 0.6; cursor: default; }
    .sync-all.is-busy { color: var(--accent); opacity: 1; }
    .sync-bar { position: absolute; left: 0; right: 0; bottom: 0; height: 2px; background: color-mix(in srgb, var(--accent) 18%, transparent); }
    .sync-bar > span { display: block; height: 100%; background: var(--accent); transition: width 300ms ease; }
    .dark-btn {
      display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 12px; border-radius: 999px; background: var(--text);
      font-size: 0.75rem; font-weight: 600; color: var(--surface-solid); text-decoration: none; white-space: nowrap;
    }
    .dark-btn:hover { opacity: 0.88; }
    .foot { margin: 0; display: flex; align-items: baseline; gap: 8px; font-size: 0.75rem; color: var(--text-muted); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .foot .eyebrow { flex: none; }
    .foot-link { margin-left: auto; display: inline-flex; align-items: center; gap: 3px; font-weight: 600; color: var(--accent); text-decoration: none; }

    /* Google Sheets: a mono heading row, then a line a table (name over its tab and rows, the last 30 days, when it was read). */
    .from { margin: -4px 0 0; display: flex; align-items: baseline; gap: 8px; font-size: 0.8125rem; color: var(--text); min-width: 0; }
    .from b { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .list { border-radius: var(--radius); border: var(--hairline) solid var(--border); background: var(--surface-solid); padding: 0 12px; }
    .list-head, .row { display: grid; grid-template-columns: minmax(0, 1fr) 90px 106px; align-items: center; gap: 10px; }
    .list-head { height: 32px; border-bottom: var(--hairline) solid var(--border); font-family: var(--mono); font-size: 0.625rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--text-muted); }
    .row { min-height: 46px; padding: 5px 0; }
    .row + .row { border-top: var(--hairline) solid var(--border); }
    .who { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
    .name { font-size: 0.8125rem; font-weight: 600; color: var(--text); text-decoration: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .name:hover { color: var(--accent); }
    .sub { font-family: var(--mono); font-size: 0.6875rem; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .strip { display: flex; align-items: center; gap: 1px; height: 16px; }
    .strip i { flex: 1; height: 14px; border-radius: 1px; background: var(--border); }
    .strip i.on { background: var(--text); }
    .no-dates { font-family: var(--mono); font-size: 0.625rem; letter-spacing: 0.04em; text-transform: uppercase; color: var(--text-muted); opacity: 0.7; }
    .c-read { display: flex; align-items: center; justify-content: flex-end; gap: 4px; }
    .list-head .c-read { justify-content: flex-end; padding-right: 30px; }
    .state {
      display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 8px; border-radius: 999px; border: var(--hairline) solid var(--border);
      font-family: var(--mono); font-size: 0.6875rem; font-weight: 600; color: var(--text); white-space: nowrap; font-variant-numeric: tabular-nums;
    }
    .ring { width: 7px; height: 7px; border-radius: 50%; box-shadow: inset 0 0 0 1.5px var(--success); }
    .state.old { color: var(--warning); }
    .state.old .ring { box-shadow: inset 0 0 0 1.5px var(--warning); }
    .state.never { color: var(--danger, #d92d20); }
    .state.never .ring { background: var(--danger, #d92d20); box-shadow: none; }
    .state.busy { color: var(--accent); }
    .state .spinner-sm { width: 10px; height: 10px; }
    .sync { width: 26px; height: 26px; }

    /* Needs you: a white box a table (how full it is, its name, what is missing, its columns), the list scrolling in the card. */
    .needs-wrap { position: relative; flex: 1; min-height: 320px; }
    .needs { position: absolute; inset: 0; overflow-y: auto; margin: 0; padding: 0 2px 2px 0; list-style: none; display: flex; flex-direction: column; gap: 10px; }
    .need { display: flex; flex-direction: column; gap: 6px; padding: 12px 14px; border-radius: var(--radius); border: var(--hairline) solid var(--border); background: var(--surface-solid); }
    .need-top { display: flex; align-items: center; gap: 8px; }
    .tag {
      display: inline-flex; align-items: center; gap: 5px; height: 20px; padding: 0 7px; border-radius: 6px; background: var(--fill);
      font-family: var(--mono); font-size: 0.6875rem; font-weight: 600; color: var(--text-muted); white-space: nowrap;
    }
    .meter { width: 64px; height: 4px; border-radius: 999px; background: var(--border); overflow: hidden; }
    .meter i { display: block; height: 100%; border-radius: inherit; background: var(--success); }
    .meter.low i { background: var(--warning); }
    .need-title { font-size: 0.9375rem; font-weight: 600; color: var(--text); text-decoration: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .need-title:hover { color: var(--accent); }
    .what { margin: 0; font-size: 0.8125rem; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .what b { margin-right: 4px; font-weight: 600; }
    .what .bad { color: var(--danger, #b42318); }
    .what .warn { color: var(--warning); }
    .col-line { display: grid; grid-template-columns: minmax(0, 1fr) 56px 64px; align-items: center; gap: 10px; margin: 0 -6px; padding: 3px 6px; border-radius: var(--radius-sm); color: inherit; text-decoration: none; }
    .col-line:hover { background: color-mix(in srgb, var(--text) 5%, transparent); }
    .col-line:hover .col { color: var(--accent); }
    .col { font-size: 0.8125rem; font-weight: 500; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .mini { height: 4px; border-radius: 999px; background: var(--border); overflow: hidden; }
    .mini i { display: block; height: 100%; background: var(--warning); border-radius: inherit; }
    .count { text-align: right; font-family: var(--mono); font-size: 0.6875rem; font-weight: 600; color: var(--warning); white-space: nowrap; font-variant-numeric: tabular-nums; }
    .actions { display: flex; align-items: center; gap: 8px; margin-top: 4px; }

    @media (max-width: 900px) {
      .pair { grid-template-columns: minmax(0, 1fr); }
      .needs-wrap { min-height: 0; }
      .needs { position: static; max-height: 520px; }
    }
  `,
})
export class MacAttention {
  readonly sheets = input.required<readonly SheetWithRows[]>();
  readonly macId = input.required<number>();
  private readonly google = inject(Google);
  /** The server version: only Needs you (no Google Sheets card). */
  readonly serverEdition = SERVER_EDITION;

  /** For each table with a date column: which of the last 30 days (today last) it dates anything on; none: it has no dates. */
  readonly activity = computed(() => {
    const index = dayIndex(this.sheets());
    const today = todayIso();
    const days = Array.from({ length: DAYS }, (_, at) => addDays(today, at - DAYS + 1));
    const out = new Map<number, { on: boolean[]; title: string }>();
    for (const sheet of this.sheets()) {
      if (!sheet.columns.some((column) => column.type === 'date')) continue;
      let records = 0;
      let dated = 0;
      const on = days.map((day) => {
        const n = index.byTable.get(day)?.find((count) => count.sheetId === sheet.sheetId)?.records ?? 0;
        records += n;
        if (n) dated += 1;
        return n > 0;
      });
      out.set(sheet.sheetId, { on, title: `Last ${DAYS} days: ${records.toLocaleString('en-US')} records dated, on ${dated} of the ${DAYS} days` });
    }
    return out;
  });
  private readonly autoSync = inject(AutoSync);
  private readonly toasts = inject(Toasts);
  /** Syncing needs the Google sign-in, as the top bar's Sync does. */
  readonly signedIn = this.google.signedIn;
  /** This card's Sync all: the tables in the order they are read and how many are done; null when it isn't reading. */
  readonly run = signal<{ ids: readonly number[]; done: number } | null>(null);

  /** What was taken off: the table, and what was missing then. */
  private readonly taken = signal<Record<string, string>>({});

  constructor() {
    effect(() => {
      const id = this.macId();
      untracked(() => this.taken.set(read(id)));
    });
  }

  private readonly all = computed(() => needsYou(this.sheets()));
  readonly needs = computed(() => this.all().filter((need) => this.taken()[need.sheetId] !== need.signature));
  readonly hidden = computed(() => this.all().length - this.needs().length);
  /** How full the tables on the list are, on average. */
  readonly averageFilled = computed(() => {
    const needs = this.needs();
    return needs.length ? Math.round(needs.reduce((sum, need) => sum + need.filled, 0) / needs.length) : 100;
  });

  dismiss(sheetId: number, signature: string) {
    this.taken.update((now) => ({ ...now, [sheetId]: signature }));
    this.save();
  }

  restore() {
    this.taken.set({});
    this.save();
  }

  private save() {
    try {
      localStorage.setItem(key(this.macId()), JSON.stringify(this.taken()));
    } catch {
      /* kept for this run only */
    }
  }

  /** The tables of this MAC that read a Google Sheet (not one the app made from the table and writes to), and when each was last read. */
  readonly connected = computed(() => {
    const titles = new Map(this.sheets().map((sheet) => [sheet.sheetId, sheet.title]));
    return this.google
      .links()
      .filter((link) => link.macId === this.macId() && link.origin !== 'app' && titles.has(link.sheetId))
      .map((link) => {
        const synced = link.lastSyncedAt ? new Date(`${link.lastSyncedAt.replace(' ', 'T')}Z`).getTime() : null;
        const state = synced === null ? 'never' : Date.now() - synced > 24 * 3_600_000 ? 'old' : 'fresh';
        return {
          sheetId: link.sheetId,
          title: titles.get(link.sheetId)!,
          tab: link.tabTitle,
          spreadsheet: link.spreadsheetTitle,
          ago: this.google.ago(link.lastSyncedAt),
          rows: link.lastRowCount,
          state,
          syncing: this.google.syncing().has(link.sheetId),
          // Still to come in Sync all (the one at `done` is being read).
          waiting: this.waiting(link.sheetId),
          // Open in the sheet view: a read would race the sheet's own saves (the top bar's Sync leaves it out too).
          held: this.autoSync.held().has(link.sheetId),
        };
      });
  });

  /** One of this MAC's tables is being read (its own Sync, the top bar's, or the app's own): Sync all waits for it. */
  readonly reading = computed(() => this.connected().some((item) => item.syncing));

  private waiting(sheetId: number) {
    const now = this.run();
    return now !== null && now.ids.indexOf(sheetId) > now.done;
  }

  /** One table: only it is read again. */
  async syncOne(sheetId: number) {
    if (this.run() || this.autoSync.held().has(sheetId)) return;
    await this.google.syncAndTell(sheetId);
  }

  /** Every table of this MAC that reads a Google Sheet (one open in the sheet view left out), each Google Sheet downloaded once. */
  async syncAll() {
    if (this.run() || this.reading()) return;
    const held = this.autoSync.held();
    const items = this.connected();
    const ids = items.filter((item) => !held.has(item.sheetId)).map((item) => item.sheetId);
    const left = items.length - ids.length;
    if (!ids.length) {
      this.toasts.show('Close the sheet view to sync that table.', 'info');
      return;
    }
    this.run.set({ ids, done: 0 });
    let outcomes: Awaited<ReturnType<Google['syncMany']>>;
    try {
      outcomes = await this.google.syncMany(ids, (done) => this.run.update((now) => now && { ...now, done }));
    } finally {
      this.run.set(null);
    }
    const titles = new Map(items.map((item) => [item.sheetId, item.title]));
    const failed = [...outcomes].filter((entry): entry is [number, Error] => entry[1] instanceof Error);
    const read = outcomes.size - failed.length;
    const rows = [...outcomes.values()].reduce((sum, outcome) => sum + (outcome instanceof Error ? 0 : outcome.rows), 0);
    if (failed.length) {
      const [sheetId, error] = failed[0];
      this.toasts.error(`${read} of ${outcomes.size} tables read. ${titles.get(sheetId)}: ${errorText(error)}`);
    } else {
      this.toasts.show(
        `${read} table${read === 1 ? '' : 's'} read from Google (${rows.toLocaleString('en-US')} rows)${left ? ` · ${left} open in sheet view left for now` : ''}`,
        'ok',
      );
    }
  }

  /** When every table reads the same spreadsheet, it is named once over them. */
  readonly oneSpreadsheet = computed(() => {
    const names = new Set(this.connected().map((item) => item.spreadsheet));
    return names.size === 1 ? [...names][0] : null;
  });

  /** The tab a table reads, said under its name only when it isn't the table's own name (and its spreadsheet when the tables read several). */
  tabSays(item: { title: string; tab: string; spreadsheet: string }) {
    const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
    const tab = plain(item.tab) === plain(item.title) ? '' : item.tab;
    return this.oneSpreadsheet() ? tab : [tab, item.spreadsheet].filter(Boolean).join(' · ');
  }

  readonly stateWords: Record<string, string> = { fresh: 'Read in the last day', old: 'Not read for more than a day', never: 'Not read yet' };

  line(records: readonly string[], more: number) {
    return recordsLine(records, more);
  }

  namesOf(columns: readonly MostlyColumn[]) {
    return columns.map((column) => column.name).join(', ');
  }

  countsOf(columns: readonly MostlyColumn[]) {
    return columns.map((column) => `${column.name}: ${column.missing} of ${column.total} missing`).join('\n');
  }

  readonly unconnected = computed(() => {
    const linked = new Set(this.connected().map((item) => item.sheetId));
    return this.sheets().filter((sheet) => !linked.has(sheet.sheetId)).map((sheet) => sheet.title);
  });
}
