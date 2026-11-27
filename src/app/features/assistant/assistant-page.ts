import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';

import { MacList } from '@core/mac-list';
import { Shell } from '@core/shell';
import { WorkbookStore } from '@core/workbook-store';
import { Icon } from '@shared/ui/icon';
import { Assistant, type Chat } from './assistant';
import { AssistantAsk } from './assistant-ask';

/** One group of the history: a heading and its chats. */
interface Group {
  label: string;
  chats: Chat[];
}

/**
 * AI chat: the whole window is the chat. Down the left, the chats of this MAC (the latest first) and a new chat; the rest is the conversation
 * with the local assistant, which answers about the MAC's data. The menu of the MAC's tables is not shown here.
 */
@Component({
  selector: 'app-assistant-page',
  imports: [RouterLink, Icon, AssistantAsk],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (store.mac(); as mac) {
      <div class="shell" [class.folded]="!historyOpen()">
        <aside class="history" aria-label="Chat history">
          <div class="h-top">
            <a class="h-back" [routerLink]="['/mac', mac.macId]" title="Back to {{ mac.macName }}" aria-label="Back"><app-icon name="arrow-left" [size]="16" /></a>
            <span class="h-title"><span class="h-mark"><app-icon name="sparkles" [size]="13" /></span> AI chat</span>
            <button type="button" class="h-fold" title="Hide the history" aria-label="Hide the history" (click)="historyOpen.set(false)"><app-icon name="panel-left" [size]="16" /></button>
          </div>
          <button type="button" class="new" [disabled]="!!assistant.busy()" (click)="assistant.newChat(mac.macId)"><app-icon name="plus" [size]="15" /> New chat</button>
          <label class="search">
            <app-icon name="search" [size]="14" />
            <input type="search" placeholder="Search chats" [value]="search()" (input)="search.set($any($event.target).value)" aria-label="Search chats" />
          </label>
          <nav class="list">
            @for (group of groups(); track group.label) {
              <span class="g-label">{{ group.label }}</span>
              @for (chat of group.chats; track chat.id) {
                <div class="item" [class.on]="chat.id === assistant.activeId(mac.macId)" [style.--i]="$index">
                  <button type="button" class="open" [title]="chat.title" (click)="assistant.select(mac.macId, chat.id)">{{ chat.title }}</button>
                  <button type="button" class="del" title="Delete this chat" aria-label="Delete this chat" (click)="assistant.deleteChat(mac.macId, chat.id)"><app-icon name="trash" [size]="13" /></button>
                </div>
              }
            } @empty {
              <p class="none">{{ search() ? 'No chat matches.' : 'Your chats show here.' }}</p>
            }
          </nav>
          <a class="model" [routerLink]="['/mac', mac.macId, 'settings']" title="The assistant is set up in Settings">
            <span class="dot" [class.on]="assistant.status()?.running" [class.off]="!assistant.ready()"></span>
            <span class="m-text">
              <b>{{ assistant.status()?.modelName ?? 'Local assistant' }}</b>
              <small>{{ assistant.ready() ? (assistant.status()?.running ? 'Running on this Mac' : 'Ready · starts when you ask') : 'Not downloaded yet' }}</small>
            </span>
            <app-icon name="settings" [size]="14" />
          </a>
        </aside>

        <section class="main">
          <header class="m-head">
            @if (!historyOpen()) {
              <button type="button" class="h-fold" title="Show the history" aria-label="Show the history" (click)="historyOpen.set(true)"><app-icon name="panel-left" [size]="16" /></button>
            }
            <span class="m-title">{{ current()?.title ?? 'New chat' }}</span>
            <span class="chip-model" [class.busy]="!!assistant.busy()"><span class="dot" [class.on]="assistant.status()?.running" [class.off]="!assistant.ready()"></span> {{ assistant.status()?.modelName ?? 'Local assistant' }}</span>
          </header>
          <app-assistant-ask [sheets]="store.sheets()" [macId]="mac.macId" [macName]="mac.macName">
            <!-- Which MAC it answers about: the one open, switched here (each MAC keeps its own chats). -->
            <button askPick type="button" class="pick" [attr.aria-expanded]="!!picker()" aria-haspopup="menu" [title]="'Asking about ' + mac.macName + ' · ' + mac.macCode + '. Choose another MAC'" (click)="openPicker($event)">
              <span class="pick-letter">{{ initial(mac.macName) }}</span>
              <span class="pick-name">{{ mac.macName }}</span>
              <app-icon name="chevron-down" [size]="14" class="pick-chev" />
            </button>
          </app-assistant-ask>
        </section>
      </div>

      @if (picker(); as at) {
        <div class="menu-scrim" (mousedown)="picker.set(null)"></div>
        <div class="menu-panel floating pick-menu" role="menu" aria-label="Ask about" [style.left.px]="at.x" [style.bottom.px]="at.bottom">
          <span class="pick-head">Ask about</span>
          @for (other of macs.macs(); track other.macId) {
            <button type="button" class="menu-item" role="menuitemradio" [attr.aria-checked]="other.macId === mac.macId" [class.is-active]="other.macId === mac.macId" (click)="choose(other.macId)">
              <span class="pick-letter">{{ initial(other.macName) }}</span>
              <span class="menu-item-text"><span class="pick-item-name">{{ other.macName }}</span><span class="menu-item-sub">{{ other.macCode }}</span></span>
              @if (other.macId === mac.macId) {
                <span class="menu-check"><app-icon name="check" [size]="14" /></span>
              }
            </button>
          }
        </div>
      }
    }
  `,
  styles: `
    /* Calm and monochrome: the text colour for what matters, greys for the rest; no gradients or glows. */
    :host { --ai-a: var(--text); --ai-b: var(--text); --ai-c: var(--text-muted); --ai-grad: var(--text); display: flex; flex-direction: column; flex: 1; min-height: 0; }
    .shell { flex: 1; min-height: 0; display: flex; gap: 12px; padding: 12px; }
    .history { flex: none; width: 272px; display: flex; flex-direction: column; gap: 10px; min-height: 0; padding: 14px 12px 12px; border: var(--hairline) solid var(--border); border-radius: 24px; background: var(--surface); box-shadow: var(--shadow-sm); animation: ai-slide 0.45s var(--ease) backwards; }
    .shell.folded .history { display: none; }
    .h-top { display: flex; align-items: center; gap: 8px; padding: 0 2px; }
    .h-title { flex: 1; display: inline-flex; align-items: center; gap: 8px; font-weight: 600; letter-spacing: -0.01em; }
    .h-mark { display: grid; place-items: center; width: 24px; height: 24px; border-radius: 8px; background: var(--fill); color: var(--text); }
    .h-back, .h-fold { flex: none; display: grid; place-items: center; width: 32px; height: 32px; border: 0; border-radius: 50%; background: transparent; color: var(--text-muted); cursor: pointer; transition: background 0.2s, color 0.2s, transform 0.2s var(--ease); }
    .h-back:hover, .h-fold:hover { background: var(--fill); color: var(--text); }
    .h-back:hover { transform: translateX(-2px); }
    /* New chat: one solid pill in the text colour. */
    .new { display: flex; align-items: center; justify-content: center; gap: 8px; height: 40px; border: 0; border-radius: 999px; background: var(--text); color: var(--surface-solid); font: inherit; font-size: 0.875rem; font-weight: 600; cursor: pointer; transition: opacity 0.2s, transform 0.2s var(--ease); }
    .new:hover:not(:disabled) { opacity: 0.86; }
    .new:active:not(:disabled) { transform: scale(0.98); }
    .new app-icon { display: inline-flex; }
    .new:disabled { opacity: 0.4; cursor: default; }
    .search { display: flex; align-items: center; gap: 8px; padding: 0 12px; height: 36px; border-radius: 12px; background: var(--field, var(--surface-solid)); color: var(--text-muted); box-shadow: inset 0 1px 2px rgba(24, 28, 44, 0.07); }
    .search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; font: inherit; font-size: 0.8125rem; color: var(--text); }
    .list { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; margin: 0 -4px; padding: 0 4px; }
    .g-label { margin: 12px 8px 4px; font-family: var(--mono); font-size: 0.625rem; font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase; color: var(--text-muted); }
    .item { position: relative; display: flex; align-items: center; border-radius: 12px; transition: background 0.2s, box-shadow 0.2s; animation: ai-rise 0.4s var(--ease) backwards; animation-delay: calc(min(var(--i, 0), 12) * 35ms); }
    .item:hover { background: var(--surface-hover, rgba(24, 28, 44, 0.05)); }
    .item.on { background: var(--surface-solid); box-shadow: var(--shadow-xs), 0 4px 12px rgba(24, 28, 44, 0.06); }
    .item.on::before { content: ''; position: absolute; left: 0; top: 9px; bottom: 9px; width: 3px; border-radius: 3px; background: var(--text); animation: ai-grow 0.35s var(--ease-spring); }
    .open { flex: 1; min-width: 0; padding: 9px 10px; border: 0; background: transparent; font: inherit; font-size: 0.8125rem; text-align: left; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; }
    .del { flex: none; display: none; place-items: center; width: 26px; height: 26px; margin-right: 4px; border: 0; border-radius: 8px; background: transparent; color: var(--text-muted); cursor: pointer; }
    .item:hover .del { display: grid; }
    .del:hover { background: var(--fill); color: var(--danger, #b42318); }
    .none { margin: 12px 8px; font-size: 0.8125rem; color: var(--text-muted); }
    .model { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-radius: 14px; background: var(--surface-solid); box-shadow: var(--shadow-xs); color: var(--text-muted); text-decoration: none; }
    .model:hover { color: var(--text); }
    .m-text { flex: 1; min-width: 0; display: flex; flex-direction: column; }
    .m-text b { font-size: 0.75rem; font-weight: 600; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .m-text small { font-size: 0.6875rem; }
    /* The model's light: a ring pulses out of it while the model is running (faster while it answers). */
    .dot { position: relative; flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--success); }
    .dot.on::after { content: ''; position: absolute; inset: 0; border-radius: 50%; background: var(--success); animation: ai-ping 2s cubic-bezier(0, 0, 0.2, 1) infinite; }
    .chip-model.busy .dot.on::after { animation-duration: 1s; }
    .dot.off { background: var(--text-muted); opacity: 0.5; }
    .main { position: relative; isolation: isolate; flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; border: var(--hairline) solid var(--border); border-radius: 24px; background: var(--surface); box-shadow: var(--shadow-sm); overflow: hidden; animation: ai-rise 0.45s var(--ease) 0.05s backwards; }
    .m-head { flex: none; display: flex; align-items: center; gap: 10px; padding: 12px 18px; border-bottom: var(--hairline) solid var(--border); background: color-mix(in srgb, var(--surface-solid) 55%, transparent); -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px); }
    .m-title { flex: 1; min-width: 0; font-weight: 600; font-size: 0.9375rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .chip-model { display: inline-flex; align-items: center; gap: 8px; padding: 5px 12px; border-radius: 999px; background: var(--surface-solid); box-shadow: var(--shadow-xs); font-size: 0.75rem; font-weight: 500; color: var(--text-muted); }
    .main app-assistant-ask { flex: 1; min-height: 0; }
    @media (max-width: 900px) { .history { position: absolute; z-index: 20; inset: 12px auto 12px 12px; } }
    @keyframes ai-rise { from { opacity: 0; transform: translateY(10px); } }
    @keyframes ai-slide { from { opacity: 0; transform: translateX(-14px); } }
    @keyframes ai-grow { from { transform: scaleY(0); } }
    @keyframes ai-ping { 75%, 100% { transform: scale(2.6); opacity: 0; } }
    /* The MAC picker under the box, as plain text until hovered. */
    .pick { display: inline-flex; align-items: center; gap: 8px; max-width: min(100%, 420px); height: 32px; padding: 0 10px 0 6px; border: 0; border-radius: 10px; background: transparent; font: inherit; font-size: 0.8125rem; font-weight: 500; color: var(--text); cursor: pointer; transition: background 0.15s; }
    .pick:hover, .pick[aria-expanded='true'] { background: var(--fill); }
    .pick-letter { flex: none; display: grid; place-items: center; width: 22px; height: 22px; border-radius: 7px; background: var(--fill); color: var(--text-muted); font-size: 0.6875rem; font-weight: 600; }
    .pick:hover .pick-letter { background: var(--surface-solid); }
    .pick-name { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .pick-chev { flex: none; display: inline-flex; color: var(--text-muted); transition: transform 0.2s var(--ease); }
    .pick[aria-expanded='true'] .pick-chev { transform: rotate(180deg); }
    .pick-menu { width: 300px; max-height: 50vh; }
    .pick-head { padding: 6px 10px 4px; font-size: 0.6875rem; font-weight: 600; color: var(--text-muted); }
    .pick-item-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .pick-menu .menu-item.is-active { background: var(--fill); color: var(--text); }
    .pick-menu .menu-item.is-active .menu-check { color: var(--text); }
  `,
})
export class AssistantPage {
  readonly store = inject(WorkbookStore);
  readonly assistant = inject(Assistant);

  readonly macs = inject(MacList);
  private readonly router = inject(Router);

  readonly historyOpen = signal(true);
  readonly search = signal('');
  /** The MAC picker, open above its button. */
  readonly picker = signal<{ x: number; bottom: number } | null>(null);

  constructor() {
    void this.assistant.refresh();
    // The chat takes the room: the sidebar folds to its icons while it is open, and comes back as it was after.
    const shell = inject(Shell);
    shell.enterSheet();
    inject(DestroyRef).onDestroy(() => shell.leaveSheet());
  }

  initial(name: string) {
    return (name.trim()[0] ?? '?').toUpperCase();
  }

  openPicker(event: MouseEvent) {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    this.picker.set({ x: Math.max(8, Math.min(box.left, window.innerWidth - 300)), bottom: window.innerHeight - box.top + 6 });
  }

  /** Another MAC: its own AI chat. */
  choose(macId: number) {
    this.picker.set(null);
    if (macId !== this.store.mac()?.macId) void this.router.navigate(['/mac', macId, 'assistant']);
  }

  readonly current = computed(() => {
    const mac = this.store.mac();
    return mac ? (this.assistant.chats().find((chat) => chat.id === this.assistant.activeId(mac.macId)) ?? null) : null;
  });

  /** This MAC's chats that match the search, in groups by how long ago they were last used. */
  readonly groups = computed<Group[]>(() => {
    const mac = this.store.mac();
    if (!mac) return [];
    const words = this.search().trim().toLowerCase();
    const chats = this.assistant.chatsOf(mac.macId).filter((chat) => !words || chat.title.toLowerCase().includes(words) || chat.turns.some((turn) => turn.question.toLowerCase().includes(words)));
    const startOfDay = new Date().setHours(0, 0, 0, 0);
    const buckets: Group[] = [
      { label: 'Today', chats: [] },
      { label: 'Yesterday', chats: [] },
      { label: 'Earlier this week', chats: [] },
      { label: 'Older', chats: [] },
    ];
    for (const chat of chats) {
      const days = Math.floor((startOfDay - new Date(chat.updatedAt).setHours(0, 0, 0, 0)) / 86_400_000);
      buckets[days <= 0 ? 0 : days === 1 ? 1 : days < 7 ? 2 : 3].chats.push(chat);
    }
    return buckets.filter((bucket) => bucket.chats.length);
  });
}
