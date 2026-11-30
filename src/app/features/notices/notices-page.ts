import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';

import { SERVER_EDITION } from '@core/edition';
import { WorkbookStore } from '@core/workbook-store';
import { Icon } from '@shared/ui/icon';
import { NoticeFeed } from './notice-feed';
import { IMPORTANCE, IMPORTANCE_LEVELS, type Importance } from './notices';

/**
 * Notifications, the bell's page: everything that needs attention, the most important first, each with its importance
 * (High: a failure, Medium: needs a look, Low: for your information) and a click to where it is seen to: every MAC's (its Data
 * Check and Google Sheets, named with its MAC) and the app's update. Inside a MAC it can be narrowed to that MAC's (kept on this Mac).
 */
@Component({
  selector: 'app-notices-page',
  imports: [RouterLink, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!inMac || store.mac()) {
      <div class="page">
        <header class="page-header">
          <a class="page-back-icon" [routerLink]="back()" [title]="inMac ? 'Back to the dashboard' : 'Back to the MACs'" aria-label="Back"><app-icon name="arrow-left" [size]="16" /></a>
          <div class="page-header-text">
            <h1 class="page-title">
              Notifications
              @if (onlyOpen() && store.mac(); as mac) {
                <span class="badge neutral">{{ mac.macCode }}</span>
              }
            </h1>
            <p class="page-desc">
              What needs your attention{{ onlyOpen() ? ' in ' + store.mac()!.macName : ' in every MAC' }}, the most important first. The bell's number counts
              the High and Medium ones.
            </p>
          </div>
        </header>

        <div class="bar">
          @if (inMac) {
            <!-- Whose the bell tells: every MAC's or only this one's; kept on this Mac. Outside a MAC every MAC's are shown. -->
            <div class="segmented" role="group" aria-label="Whose notifications">
              <button type="button" class="segment" [attr.aria-pressed]="feed.scope() === 'all'" title="Every MAC's notifications, each named with its MAC" (click)="feed.setScope('all')"><app-icon name="building" [size]="13" /> All MACs</button>
              <button type="button" class="segment" [attr.aria-pressed]="feed.scope() === 'mac'" [title]="'Only the notifications of ' + (store.mac()?.macName ?? 'this MAC') + ', and the app update'" (click)="feed.setScope('mac')"><span class="letter">{{ initial() }}</span> This MAC</button>
            </div>
          }
        @if (list().length) {
          <div class="segmented" role="group" aria-label="Show by importance">
            <button type="button" class="segment" [attr.aria-pressed]="active() === 'all'" (click)="show.set('all')">All <span class="n">{{ list().length }}</span></button>
            @for (level of levels; track level.key) {
              <button type="button" class="segment" [attr.aria-pressed]="active() === level.key" [disabled]="!counts()[level.key]" [title]="level.about" (click)="show.set(level.key)">
                <span class="dot" [class]="'dot ' + level.key" aria-hidden="true"></span>{{ level.label }} <span class="n">{{ counts()[level.key] }}</span>
              </button>
            }
          </div>
        }
        </div>

        @if (list().length) {
          <div class="card is-flush">
            <ul class="list">
              @for (item of shown(); track item.id) {
                <li>
                  <a class="row" [routerLink]="item.link">
                    <span class="mark" [class]="'mark ' + item.tone"><app-icon [name]="item.icon" [size]="16" /></span>
                    <span class="text">
                      <strong>{{ item.title }}</strong>
                      @if (item.detail) {
                        <small>{{ item.detail }}</small>
                      }
                    </span>
                    @if (item.mac && !onlyOpen()) {
                      <span class="badge neutral mac" [title]="item.mac.name">{{ item.mac.code }}</span>
                    }
                    <span
                      class="badge importance"
                      [class.danger]="item.tone === 'danger'"
                      [class.warning]="item.tone === 'warning'"
                      [class.neutral]="item.tone === 'info'"
                      [title]="importance[item.tone].about"
                      [attr.aria-label]="'Importance: ' + importance[item.tone].label"
                      >{{ importance[item.tone].label }}</span
                    >
                    <app-icon class="go" name="chevron-right" [size]="16" />
                  </a>
                </li>
              }
            </ul>
          </div>
        } @else {
          <div class="card">
            <div class="empty-state">
              <span class="empty-icon-wrap"><app-icon name="bell" [size]="24" /></span>
              <strong>You're all caught up</strong>
              <p>
                Nothing needs your attention right now. An app update{{ serverEdition ? ' and problems the Data Check finds show here.' : ', problems the Data Check finds and Google Sheets that cannot be read show here.' }}
                @if (onlyOpen()) {
                  Choose All MACs to see the others'.
                }
              </p>
            </div>
          </div>
        }
      </div>
    }
  `,
  styles: `
    .bar { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
    .segmented { flex: none; }
    .segment app-icon { display: inline-flex; }
    .letter { font-size: 0.75rem; font-weight: 600; color: var(--accent); }
    .mac { flex: none; max-width: 10rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .n { font-variant-numeric: tabular-nums; color: var(--text-muted); }
    .segment:disabled { cursor: default; opacity: 0.45; }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--text-muted); }
    .dot.high { background: var(--danger); }
    .dot.medium { background: var(--warning); }
    .card { flex: none; max-width: 56rem; }
    .list { margin: 0; padding: 0; list-style: none; }
    .list li + li { border-top: var(--hairline) solid var(--border); }
    .row { display: flex; align-items: center; gap: 14px; padding: 14px 18px; color: var(--text); text-decoration: none; }
    .row:hover { background: var(--surface-hover); }
    .row:focus-visible { outline-offset: -2px; }
    .mark { flex: none; width: 34px; height: 34px; display: inline-flex; align-items: center; justify-content: center; border-radius: 50%; background: var(--fill); color: var(--text-muted); }
    .mark.warning { background: var(--warning-soft); color: var(--warning); }
    .mark.danger { background: var(--danger-soft); color: var(--danger); }
    .text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    strong { font-size: 0.875rem; font-weight: 600; line-height: 1.35; }
    small { font-size: 0.8125rem; color: var(--text-muted); line-height: 1.4; overflow-wrap: anywhere; }
    .importance { flex: none; min-width: 64px; justify-content: center; }
    .go { flex: none; color: var(--text-muted); }
  `,
})
export class NoticesPage {
  /** The server version has no Google Sheets to tell about. */
  readonly serverEdition = SERVER_EDITION;
  readonly store = inject(WorkbookStore);
  readonly feed = inject(NoticeFeed);
  /** Opened inside a MAC (/mac/:id/notifications), not on its own. */
  readonly inMac = inject(ActivatedRoute).parent?.snapshot.paramMap.has('macId') ?? false;

  readonly importance = IMPORTANCE;
  readonly levels = IMPORTANCE_LEVELS;
  readonly show = signal<'all' | Importance>('all');

  private readonly macId = computed(() => (this.inMac ? (this.store.mac()?.macId ?? null) : null));
  /** Only the open MAC's are listed. */
  readonly onlyOpen = computed(() => this.macId() !== null && this.feed.scope() === 'mac');
  readonly initial = computed(() => [...(this.store.mac()?.macName.trim() ?? '')][0] ?? 'M');
  readonly list = computed(() => this.feed.for(this.macId()));
  readonly counts = computed(() => {
    const counts: Record<Importance, number> = { high: 0, medium: 0, low: 0 };
    for (const item of this.list()) counts[IMPORTANCE[item.tone].key]++;
    return counts;
  });
  /** The level chosen, or all; a level left empty (its notices seen to) shows all again. */
  readonly active = computed(() => {
    const level = this.show();
    return level !== 'all' && this.counts()[level] ? level : 'all';
  });
  readonly shown = computed(() => {
    const level = this.active();
    return level === 'all' ? this.list() : this.list().filter((item) => IMPORTANCE[item.tone].key === level);
  });
  readonly back = computed<unknown[]>(() => (this.inMac && this.store.mac() ? ['/mac', this.store.mac()!.macId] : ['/']));
}
