import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';

import { Icon } from '@shared/ui/icon';
import { NoticeFeed } from './notice-feed';
import { noticeCount } from './notices';

/**
 * The bell on the Soft icon rail (the web system's notification bell): a red count of what needs attention, and a click opens
 * the Notifications page, which lists it all with its importance (every MAC's, or only the open MAC's as chosen there). An app
 * update waiting, problems the Data Check found, and Google Sheets that failed or were not read for a day (see notices.ts).
 */
@Component({
  selector: 'app-notification-bell',
  imports: [Icon, RouterLink, RouterLinkActive],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <a class="rail-btn bell" [routerLink]="link()" routerLinkActive="active" [attr.aria-label]="count() ? 'Notifications, ' + count() + ' need you' : 'Notifications'" [title]="count() ? 'Notifications: ' + count() + ' need you' : 'Notifications'">
      <app-icon name="bell" [size]="19" />
      @if (count()) {
        <span class="badge">{{ count() > 9 ? '9+' : count() }}</span>
      }
    </a>
  `,
  styles: `
    :host { position: relative; display: inline-flex; }
    .bell { position: relative; }
    .badge { position: absolute; top: -3px; right: -3px; min-width: 17px; height: 17px; padding: 0 4px; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; border-radius: 999px; background: var(--danger); color: #fff; font-size: 0.625rem; font-weight: 700; font-variant-numeric: tabular-nums; box-shadow: 0 0 0 2px #fff; }
  `,
})
export class NotificationBell {
  /** The open MAC (none on the overview and in Settings: every MAC's are told there). */
  readonly macId = input<number | null>(null);
  private readonly feed = inject(NoticeFeed);

  readonly link = computed<unknown[]>(() => {
    const macId = this.macId();
    return macId === null ? ['/notifications'] : ['/mac', macId, 'notifications'];
  });
  readonly count = computed(() => noticeCount(this.feed.for(this.macId())));
}
