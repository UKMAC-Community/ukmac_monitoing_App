import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef, inject, signal, untracked, viewChild } from '@angular/core';

import { accountRoleText, agoText, ServerSync } from '@core/server-sync';
import { Toasts } from '@core/toast';
import { Icon } from '@shared/ui/icon';

/**
 * Settings' Server section: sign in to the UKMAC server with its address, an email and a password; once signed in, the account,
 * when the copy on this computer was last brought up to date, Sync now and Sign out. The password is read from its field when
 * Sign in is pressed, handed to the backend, and the field emptied: the app keeps it nowhere.
 */
@Component({
  selector: 'app-server-account',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card">
      <div class="row-head">
        <span class="tile-icon"><app-icon name="database" [size]="18" /></span>
        <div class="grow">
          <h2 class="card-title">UKMAC server</h2>
          <p class="card-desc">
            The farms, their tables and rows are kept on the UKMAC server. Sign in with the email and password an admin gave you. This
            computer keeps a copy of what you may see, so it can be read without internet, and brings it up to date every 2 minutes.
            Changes need the internet: each one goes to the server first.
          </p>
        </div>
      </div>

      @if (!sync.status()) {
        <div class="setting-row"><span class="skeleton sk-line"></span></div>
      } @else if (sync.account(); as account) {
        <div class="setting-row">
          <div class="setting-text">
            <span class="setting-title who">
              <span class="avatar is-sm">{{ initial() }}</span>
              {{ account.fullName || account.email }}
              @if (roleText()) {
                <span class="badge neutral">{{ roleText() }}</span>
              }
            </span>
            <span class="setting-desc account-email">{{ account.email }}@if (sync.status()?.url) { · {{ sync.status()?.url }}}</span>
          </div>
          <div class="actions">
            <button type="button" class="btn btn-secondary btn-sm sign-out" [disabled]="signingOut()" (click)="signOut()">
              <app-icon name="log-out" /> {{ signingOut() ? 'Signing out…' : 'Sign out' }}
            </button>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-text">
            <span class="setting-title">Last sync</span>
            @if (sync.pulling()) {
              <span class="setting-desc sync-state">Syncing…</span>
            } @else if (sync.lastError(); as problem) {
              <span class="setting-desc sync-state is-error">Not synced: {{ problem }}</span>
              @if (sync.lastPullAt()) {
                <span class="setting-desc">Last synced {{ ago() }}.</span>
              }
            } @else if (sync.lastPullAt()) {
              <span class="setting-desc sync-state">Synced {{ ago() }}</span>
            } @else {
              <span class="setting-desc sync-state">Not synced yet</span>
            }
          </div>
          <div class="actions">
            <button type="button" class="btn btn-secondary btn-sm sync-now" [disabled]="sync.pulling()" (click)="syncNow()">
              <app-icon name="refresh" /> {{ sync.pulling() ? 'Syncing…' : 'Sync now' }}
            </button>
          </div>
        </div>
      } @else {
        <!-- novalidate: an address the browser finds wrong still goes to the backend, which says what is wrong in plain words. -->
        <form class="sign-in" novalidate (submit)="$event.preventDefault(); signIn()">
          <div class="form-stack">
            <label class="form-group">
              <span class="form-label">Server address</span>
              <input
                class="input-field"
                name="server"
                type="url"
                autocomplete="url"
                spellcheck="false"
                placeholder="https://ukmac.example.test"
                [value]="url()"
                (input)="url.set($any($event.target).value)"
              />
              <span class="form-hint">As your admin gave it to you.</span>
            </label>
            <label class="form-group">
              <span class="form-label">Email</span>
              <input
                class="input-field"
                name="email"
                type="email"
                autocomplete="username"
                spellcheck="false"
                placeholder="name@example.test"
                [value]="email()"
                (input)="email.set($any($event.target).value)"
              />
            </label>
            <label class="form-group">
              <span class="form-label">Password</span>
              <input #passwordField class="input-field" name="password" type="password" autocomplete="current-password" (input)="hasPassword.set(!!$any($event.target).value)" />
            </label>
            @if (error()) {
              <div class="alert-box error" role="alert">{{ error() }}</div>
            }
            <div class="form-actions is-start">
              <button type="submit" class="btn btn-primary btn-sm" [disabled]="sync.signingIn() || !canSignIn()">
                {{ sync.signingIn() ? 'Signing in…' : 'Sign in' }}
              </button>
              <span class="after">There is no sign-up: an admin makes your account on the server.</span>
            </div>
          </div>
        </form>
      }
    </section>
  `,
  styles: `
    .row-head { display: flex; gap: 14px; margin-bottom: 6px; }
    .tile-icon { flex: none; width: 38px; height: 38px; border-radius: 10px; background: var(--accent-soft); color: var(--accent); display: inline-flex; align-items: center; justify-content: center; }
    .card-desc { line-height: 1.55; }
    .setting-row { border-top: var(--hairline) solid var(--border); }
    .actions { display: flex; gap: 8px; flex: none; }
    .who { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .sync-state.is-error { color: var(--danger, #b42318); }
    .sk-line { width: 280px; max-width: 100%; height: 14px; margin-top: 6px; }
    .sign-in { padding-top: 16px; border-top: var(--hairline) solid var(--border); }
    .sign-in .form-stack { max-width: 420px; }
    .after { flex: 1 1 220px; font-size: 0.75rem; line-height: 1.45; color: var(--text-muted); }
  `,
})
export class ServerAccount {
  readonly sync = inject(ServerSync);
  private readonly toasts = inject(Toasts);
  private readonly passwordField = viewChild<ElementRef<HTMLInputElement>>('passwordField');

  readonly url = signal('');
  readonly email = signal('');
  /** Whether something is typed in the password field (the password itself is never kept here). */
  readonly hasPassword = signal(false);
  /** Why the last sign-in failed, as the server said it. */
  readonly error = signal('');
  readonly signingOut = signal(false);
  /** Now, a little behind: "2 min ago" moves on by itself. */
  private readonly now = signal(Date.now());

  readonly canSignIn = computed(() => !!this.url().trim() && !!this.email().trim() && this.hasPassword());
  readonly ago = computed(() => agoText(this.sync.lastPullAt(), this.now()));
  readonly roleText = computed(() => accountRoleText(this.sync.account()?.role));
  readonly initial = computed(() => {
    const account = this.sync.account();
    return ((account?.fullName || account?.email || '?').trim()[0] ?? '?').toUpperCase();
  });

  constructor() {
    // The address last used, ready to sign in again (unless something was typed already).
    effect(() => {
      const url = this.sync.status()?.url ?? '';
      if (url && !untracked(this.url)) this.url.set(url);
    });
    const clock = setInterval(() => this.now.set(Date.now()), 30_000);
    inject(DestroyRef).onDestroy(() => clearInterval(clock));
  }

  async signIn() {
    const field = this.passwordField()?.nativeElement;
    const password = field?.value ?? '';
    if (!this.url().trim() || !this.email().trim() || !password || this.sync.signingIn()) return;
    this.error.set('');
    // Off the screen at once: it is only handed to the backend.
    if (field) field.value = '';
    this.hasPassword.set(false);
    const refused = await this.sync.signIn(this.url(), this.email(), password);
    if (refused) {
      this.error.set(refused);
      return;
    }
    this.toasts.show(`Signed in as ${this.sync.account()?.email ?? this.email().trim()}`);
  }

  async signOut() {
    this.signingOut.set(true);
    try {
      const failed = await this.sync.signOut();
      if (failed) this.toasts.error(failed);
      else this.toasts.show('Signed out of the UKMAC server.');
    } finally {
      this.signingOut.set(false);
    }
  }

  async syncNow() {
    await this.sync.pull();
  }
}
