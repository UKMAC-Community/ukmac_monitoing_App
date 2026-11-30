import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';

import { Api, errorText } from './api';
import { SERVER_EDITION } from './edition';
import { MacList } from './mac-list';
import type { PullReport, ServerStatus } from './models';
import { PowerBi } from './powerbi';
import { WorkbookStore } from './workbook-store';

/** How often the copy is brought up to date while the app is open. */
export const PULL_EVERY_MS = 2 * 60_000;
/** A pull asked for while something was being saved: tried again this soon. */
export const SAVE_WAIT_MS = 1_500;
/** Back to the window: a pull, unless one ended this recently. */
export const FOCUS_GAP_MS = 20_000;

/** What is shown until the server has answered, or when it can't be asked: nobody signed in. */
const SIGNED_OUT: ServerStatus = { url: null, signedIn: false, account: null, lastPullAt: null, lastError: null };

/**
 * The sign-in to the UKMAC server, and the copy on this computer kept up to date from it (docs/SERVER.md). The server version's
 * stand-in for AutoSync, which follows Google Sheets.
 *
 * Signed in, the copy is pulled at start, after sign-in, every 2 minutes while the app is open, when the window gets focus, and
 * with Sync now. Never two pulls at once, and never while a change is being saved (it waits for the save). A table open in the
 * sheet view to be edited holds pulls back (`hold`): reading the tables again under the editor could send what it showed before
 * over someone else's change. After each pull the farm list is read again, and so is the open farm.
 */
@Injectable({ providedIn: 'root' })
export class ServerSync {
  private readonly api = inject(Api);
  private readonly store = inject(WorkbookStore);
  private readonly macs = inject(MacList);
  private readonly powerBi = inject(PowerBi);

  /** The server's answer to who is signed in; null until it has been asked. */
  readonly status = signal<ServerStatus | null>(null);
  /** A pull is under way. */
  readonly pulling = signal(false);
  /** When the copy was last brought up to date (UTC, `YYYY-MM-DD HH:MM:SS`). */
  readonly lastPullAt = signal<string | null>(null);
  /** Why the last pull failed, or what went wrong in it, in plain words; null once a pull works. */
  readonly lastError = signal<string | null>(null);
  /** The sign-in is being checked by the server. */
  readonly signingIn = signal(false);

  readonly signedIn = computed(() => this.status()?.signedIn ?? false);
  readonly account = computed(() => (this.status()?.signedIn ? (this.status()?.account ?? null) : null));

  private started = false;
  private running: Promise<PullReport | null> | null = null;
  private lastEnded = 0;
  private holds = 0;
  /** A pull was held back by a table open in the sheet view: done once it is let go. */
  private heldBack = false;
  private interval: ReturnType<typeof setInterval> | undefined;
  private saveWait: ReturnType<typeof setTimeout> | undefined;
  private readonly onFocus = () => this.pullOnFocus();
  private readonly onVisible = () => {
    if (!document.hidden) this.pullOnFocus();
  };
  private readonly onOnline = () => void this.pull();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stop());
  }

  /** Asks who is signed in, pulls if someone is, then keeps pulling while the app is open. Once only. */
  async init() {
    if (this.started || !SERVER_EDITION) return;
    this.started = true;
    await this.refreshStatus();
    this.interval = setInterval(() => void this.pull(), PULL_EVERY_MS);
    window.addEventListener('focus', this.onFocus);
    document.addEventListener('visibilitychange', this.onVisible);
    // The internet back: catch up at once.
    window.addEventListener('online', this.onOnline);
    if (this.signedIn()) void this.pull();
  }

  private stop() {
    clearInterval(this.interval);
    clearTimeout(this.saveWait);
    if (!this.started) return;
    window.removeEventListener('focus', this.onFocus);
    document.removeEventListener('visibilitychange', this.onVisible);
    window.removeEventListener('online', this.onOnline);
  }

  /** Reads who is signed in from the backend; when it can't be asked, nobody is. */
  async refreshStatus() {
    try {
      this.adopt(await this.api.serverStatus());
    } catch (error) {
      if (this.status() === null) this.status.set(SIGNED_OUT);
      if (!this.lastError()) this.lastError.set(errorText(error));
    }
  }

  private adopt(status: ServerStatus) {
    this.status.set(status);
    if (status.lastPullAt && (!this.lastPullAt() || status.lastPullAt > this.lastPullAt()!)) this.lastPullAt.set(status.lastPullAt);
    if (this.lastError() === null && status.lastError) this.lastError.set(status.lastError);
  }

  /**
   * Signs in. The password goes to the backend only (it is not kept here). Signed in, the copy is pulled at once. Returns
   * the server's reason when it refused, or null.
   */
  async signIn(url: string, email: string, password: string): Promise<string | null> {
    if (this.signingIn()) return null;
    this.signingIn.set(true);
    try {
      const status = await this.api.serverSignIn(url.trim(), email.trim(), password);
      this.lastError.set(null);
      this.adopt(status);
      if (!status.signedIn) return 'The server did not sign you in. Check the address, email and password.';
    } catch (error) {
      return errorText(error);
    } finally {
      this.signingIn.set(false);
    }
    // Signing in already brought the copy up to date (server_sign_in pulls every farm): only the screens follow.
    void this.afterPull();
    return null;
  }

  /** Signs out (the server address stays, for the next sign-in). Returns why it failed, or null. */
  async signOut(): Promise<string | null> {
    try {
      this.status.set(await this.api.serverSignOut());
      this.lastError.set(null);
      this.lastPullAt.set(null);
      return null;
    } catch (error) {
      return errorText(error);
    }
  }

  /** A table is open in the sheet view to be edited: pulls wait until the returned function lets it go. */
  hold(): () => void {
    this.holds += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holds -= 1;
      if (this.holds === 0 && this.heldBack) {
        this.heldBack = false;
        // A moment later: a hold let go and taken again at once (another table opened in the sheet view) keeps waiting.
        setTimeout(() => void this.pull());
      }
    };
  }

  /**
   * Brings the copy up to date from the server, then reads the farm list and the open farm again. A pull under way is
   * joined, not started twice. Waits while a change is being saved, and while a table is held open in the sheet view.
   * Resolves with what the pull brought, or null when nothing was pulled (signed out, waiting, or it failed: `lastError`).
   */
  pull(): Promise<PullReport | null> {
    if (this.running) return this.running;
    if (!this.signedIn()) return Promise.resolve(null);
    if (this.holds > 0) {
      this.heldBack = true;
      return Promise.resolve(null);
    }
    if (this.store.saving() > 0) {
      // After the save: a pull now could read the copy before the change is in it.
      clearTimeout(this.saveWait);
      this.saveWait = setTimeout(() => void this.pull(), SAVE_WAIT_MS);
      return Promise.resolve(null);
    }
    clearTimeout(this.saveWait);
    this.running = this.run().finally(() => {
      this.running = null;
      this.lastEnded = Date.now();
    });
    return this.running;
  }

  private async run(): Promise<PullReport | null> {
    this.pulling.set(true);
    try {
      let report: PullReport;
      try {
        report = await this.api.serverPull(null);
      } catch (error) {
        this.lastError.set(errorText(error));
        // The sign-in may have ended (the account was turned off, the session expired): the screen says so.
        await this.refreshStatus();
        return null;
      }
      this.lastPullAt.set(report.at);
      this.lastError.set(report.problems.length ? report.problems.join(' ') : null);
      await this.afterPull();
      return report;
    } finally {
      this.pulling.set(false);
    }
  }

  /** The farm list and the open farm read again from the copy (the screen changes only where the copy did). */
  private async afterPull() {
    const before = JSON.stringify(this.macs.macs());
    await this.macs.refresh();
    const farmsChanged = JSON.stringify(this.macs.macs()) !== before;
    const openChanged = this.store.saving() > 0 ? false : await this.store.refreshFromCopy();
    // The Power BI file follows what came in (a change in the open farm is counted by its own save; this one is not).
    if (farmsChanged || openChanged) this.powerBi.changed();
  }

  private pullOnFocus() {
    if (this.running || Date.now() - this.lastEnded < FOCUS_GAP_MS) return;
    void this.pull();
  }
}

/** "just now", "2 min ago", "3 h ago", or the date, from the backend's UTC time (`YYYY-MM-DD HH:MM:SS`). */
export function agoText(utc: string | null, now = Date.now()): string {
  if (!utc) return 'never';
  const then = new Date(`${utc.replace(' ', 'T')}Z`).getTime();
  if (!Number.isFinite(then)) return utc;
  const minutes = Math.max(0, Math.round((now - then) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(then).toLocaleDateString('en-GB', { timeZone: 'Asia/Phnom_Penh' });
}

/** An account's role in plain words. */
export function accountRoleText(role: string | null | undefined): string {
  switch (role) {
    case 'admin':
      return 'Admin';
    case 'developer':
      return 'Developer';
    case 'user':
      return 'Farm team';
    default:
      return '';
  }
}
