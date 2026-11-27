import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, signal, untracked, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';

import type { SheetWithRows } from '@core/models';
import { formatDate, isIsoDate, todayIso } from '@shared/sheet/columns';
import { Icon } from '@shared/ui/icon';
import { Assistant, type Turn } from './assistant';
import { type Answer, answerBlocks } from './assistant-answer';
import { type Rag, runRag } from './assistant-rag';

/** One of the queries the app ran for an answer, shown inside it as a step. */
interface Step {
  title: string;
  detail: string;
  /** How it was called: a function and its arguments. */
  call?: string;
  /** The result, line by line. A long one is folded away. */
  lines?: string[];
  state: 'ok' | 'warn';
}

/** The queries behind an answer: what the app understood, each query it ran with its result, and the assistant's part. */
export function stepsOf(turn: Turn): Step[] {
  const { rag } = turn;
  const steps: Step[] = [{ title: 'Understood the question', detail: rag.understood.length ? rag.understood.join(' · ') : 'No table, day or plot recognised', state: 'ok' }];
  for (const query of rag.queries) steps.push({ title: query.title, detail: query.sql, call: query.call, lines: query.lines, state: query.warn ? 'warn' : 'ok' });
  if (rag.records > 0) {
    steps.push({
      title: 'Checked how the records relate',
      detail: 'Planting date of each plot, records with no plot, dates in the future',
      lines: rag.notes.length ? rag.notes : ["Nothing that doesn't fit."],
      state: rag.notes.length ? 'warn' : 'ok',
    });
  }
  if (turn.seconds !== null) steps.push({ title: 'Asked the assistant', detail: `Put the results into words in ${turn.seconds.toFixed(1)} s, on this Mac`, call: 'assistant.answer(results, records, question)', state: 'ok' });
  return steps;
}

/** The AI chat: ask the local assistant about the MAC's data. The app runs the queries (finds the records, works out how they relate); the assistant puts it into words. */
@Component({
  selector: 'app-assistant-ask',
  imports: [Icon, NgTemplateOutlet, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="chat">
      <div class="thread" #thread>
        @if (!assistant.status()) {
          <p class="note">Looking for the assistant…</p>
        } @else if (!assistant.status()!.supported) {
          <p class="note">The local assistant isn't available on this system yet: it runs on a Mac.</p>
        } @else if (!assistant.ready()) {
          <div class="empty">
            <span class="logo"><app-icon name="sparkles" [size]="22" /></span>
            <strong>Set up the assistant first</strong>
            <p>It needs a one-time download ({{ gb() }}), then it works on this Mac without the internet.</p>
            <a class="btn btn-primary btn-sm" [routerLink]="['/mac', macId(), 'settings']" fragment="assistant"><app-icon name="download" /> Set it up in Settings</a>
          </div>
        } @else {
          @if (!turns().length && !pending()) {
            <div class="empty hello">
              <span class="logo"><app-icon name="sparkles" [size]="24" /></span>
              <h2>What would you like to know about <span class="glow-text">{{ macName() }}</span>?</h2>
              <p>I search every table, work out how the records relate, and show you each query I ran.</p>
              <div class="cards">
                @for (sample of samples(); track sample.text) {
                  <button type="button" class="card-q" [style.--i]="$index" (click)="pick(sample.text)">
                    <span class="card-icon"><app-icon [name]="sample.icon" [size]="16" /></span>
                    <span class="card-text">{{ sample.text }}</span>
                    <app-icon name="arrow-right" [size]="15" class="card-go" />
                  </button>
                }
              </div>
            </div>
          }
          <!-- Each answer keeps its own place (a closed or open "how I found it" stays with that answer, here and in other chats). -->
          @for (turn of turns(); track turn) {
            @let settled = turn === fresh() && waited();
            <div class="msg user" [class.settled]="settled"><p>{{ turn.question }}</p></div>
            <div class="msg bot" [class.settled]="settled">
              <span class="avatar"><app-icon name="sparkles" [size]="15" /></span>
              <div class="bot-body">
                <!-- How the app found it: one quiet line, closed until asked for; the answer below is the main thing. A greeting, which ran no query, has none. -->
                @if (turn.rag.queries.length) {
                <details class="steps" [open]="opened().has(turn)" (toggle)="setOpen(turn, $any($event.target).open)">
                  <summary>
                    <app-icon name="chevron-right" [size]="12" class="chev" />
                    <span>{{ summaryOf(turn) }}</span>
                    @if (turn.rag.notes.length) {
                      <span class="flag"><app-icon name="alert" [size]="11" /> {{ turn.rag.notes.length }} thing{{ turn.rag.notes.length === 1 ? '' : 's' }} to look at</span>
                    }
                  </summary>
                  <ol class="trail">
                    @for (step of steps(turn); track $index) {
                      <li [class.warn]="step.state === 'warn'">
                        <span class="tick"><app-icon [name]="step.state === 'warn' ? 'alert' : 'check'" [size]="12" /></span>
                        <div class="step">
                          <b>{{ step.title }}</b>
                          @if (step.call) {
                            <code class="call"><span class="fn">ƒ</span> {{ step.call }}</code>
                          }
                          <span class="detail">{{ step.detail }}</span>
                          @if (step.lines && step.lines.length <= 4) {
                            <ul [class.warn]="step.state === 'warn'">
                              @for (line of step.lines; track $index) {
                                <li>{{ line }}</li>
                              }
                            </ul>
                          } @else if (step.lines) {
                            <ul [class.warn]="step.state === 'warn'">
                              @for (line of step.lines.slice(0, 3); track $index) {
                                <li>{{ line }}</li>
                              }
                            </ul>
                            <details class="records">
                              <summary>Show all {{ step.lines.length }} lines</summary>
                              <pre>{{ step.lines.join('\n') }}</pre>
                            </details>
                          }
                        </div>
                      </li>
                    }
                  </ol>
                </details>
                }
                @let shown = answerOf(turn);
                @let reveal = turn === fresh();
                <!-- A new answer comes in word by word (read out whole, from the hidden copy); an older one is there at once. -->
                <div class="said" [class.reveal]="reveal">
                  @if (reveal) {
                    <span class="sr">{{ turn.answer }}</span>
                  }
                  <div class="blocks" [attr.aria-hidden]="reveal ? 'true' : null">
                    @for (block of shown.blocks; track $index) {
                      @switch (block.kind) {
                        @case ('h') {
                          <h4><ng-container *ngTemplateOutlet="lineTpl; context: { $implicit: block.line }" /></h4>
                        }
                        @case ('p') {
                          <p><ng-container *ngTemplateOutlet="lineTpl; context: { $implicit: block.line }" /></p>
                        }
                        @default {
                          @if (block.kind === 'ol') {
                            <ol class="list" [class.kv]="block.leads">
                              @for (item of block.items; track $index) {
                                <li><ng-container *ngTemplateOutlet="itemTpl; context: { $implicit: item, n: $index + 1, kv: block.leads }" /></li>
                              }
                            </ol>
                          } @else {
                            <ul class="list" [class.kv]="block.leads">
                              @for (item of block.items; track $index) {
                                <li><ng-container *ngTemplateOutlet="itemTpl; context: { $implicit: item, n: 0, kv: block.leads }" /></li>
                              }
                            </ul>
                          }
                        }
                      }
                    }
                  </div>
                </div>
                @if (turn.rag.sources.length) {
                  <div class="refs" [class.after]="reveal" [style.--n]="reveal ? shown.words : 0">
                    <span class="refs-label">Sources</span>
                    @for (source of turn.rag.sources; track source.sheetId; let n = $index) {
                      <a class="ref" [routerLink]="['/mac', macId(), 'table', source.sheetId]" [title]="'Open ' + source.table + ': ' + source.columns.join(', ')">
                        <span class="ref-n">{{ n + 1 }}</span>
                        <span class="ref-text"><b>{{ source.table }}</b><small>{{ source.columns.length ? source.columns.join(', ') + ' · ' : '' }}{{ source.rows }} record{{ source.rows === 1 ? '' : 's' }}</small></span>
                      </a>
                    }
                  </div>
                }
              </div>
            </div>
          }
          @if (pending(); as asking) {
            <div class="msg user"><p>{{ asking.question }}</p></div>
            <div class="msg bot">
              <span class="avatar thinking"><app-icon name="sparkles" [size]="15" /></span>
              <div class="bot-body">
                <!-- While it works: what is done (a grey tick, one line each), what it is doing now, and faint lines where the answer will come. -->
                <span class="sr" role="status">The assistant is writing the answer</span>
                <ol class="trail live">
                  <li style="--i: 0"><span class="tick"><app-icon name="check" [size]="12" /></span><div class="step"><b>Understood the question</b><span class="detail">{{ asking.rag.understood.length ? asking.rag.understood.join(' · ') : 'No table, day or plot recognised' }}</span></div></li>
                  @for (query of asking.rag.queries; track $index) {
                    <li [style.--i]="$index + 1"><span class="tick"><app-icon name="check" [size]="12" /></span><div class="step"><b>{{ query.title }}</b><span class="detail">{{ query.lines[0] }}</span></div></li>
                  }
                  <li [style.--i]="asking.rag.queries.length + 1">
                    <span class="tick"><span class="spinner"></span></span>
                    <div class="step"><b class="shimmer">Writing the answer…</b><span class="detail">The first question of a session loads the model: a few seconds.</span></div>
                  </li>
                </ol>
                <div class="ghost" aria-hidden="true" [style.--steps]="asking.rag.queries.length + 2"><i></i><i></i><i></i></div>
              </div>
            </div>
          }
          @if (assistant.error()) {
            <div class="alert-box error" role="alert">{{ assistant.error() }}</div>
          }
        }
      </div>

      @if (assistant.ready()) {
        <form class="composer" [class.busy]="!!assistant.busy()" (submit)="$event.preventDefault(); ask()">
          <input
            type="text"
            autocomplete="off"
            [value]="question()"
            (input)="question.set($any($event.target).value)"
            [placeholder]="'Ask anything about ' + macName() + ', e.g. What happened on ' + example() + '?'"
            [disabled]="!!assistant.busy()"
            aria-label="Your question"
          />
          <button type="submit" class="send" [class.ready]="!!question().trim() && !assistant.busy()" [disabled]="!!assistant.busy() || !question().trim()" aria-label="Ask">
            @if (assistant.busy()) {
              <span class="send-spin"></span>
            } @else {
              <app-icon name="arrow-up" [size]="16" />
            }
          </button>
        </form>
        <div class="under"><ng-content select="[askPick]" /></div>
        <small class="foot">Runs on this Mac: nothing is sent anywhere. A small model can slip: the queries under each answer show what it was given.</small>
      }
    </div>

    <!-- A line of the answer: its label (bold), then the rest; numbers stand out. -->
    <ng-template #lineTpl let-line>
      @if (line.lead) {
        <strong class="lead"><ng-container *ngTemplateOutlet="piecesTpl; context: { $implicit: [line.lead] }" /><span class="w" [style.--w]="line.lead.from">: </span></strong>
      }
      <ng-container *ngTemplateOutlet="piecesTpl; context: { $implicit: line.rest }" />
    </ng-template>
    <!-- A list item. In a list of mostly labelled lines, the label and the rest are two columns, so it reads like a table. -->
    <ng-template #itemTpl let-item let-n="n" let-kv="kv">
      <span class="mark">{{ n ? n + '.' : '' }}</span>
      @if (item.lead) {
        <strong class="lead"><ng-container *ngTemplateOutlet="piecesTpl; context: { $implicit: [item.lead] }" />@if (!kv) {<span class="w" [style.--w]="item.lead.from">: </span>}</strong>
      }
      <span class="rest" [class.wide]="!item.lead"><ng-container *ngTemplateOutlet="piecesTpl; context: { $implicit: item.rest }" /></span>
    </ng-template>
    <ng-template #piecesTpl let-pieces>
      @for (piece of pieces; track $index) {
        @if (piece.bold) {
          <b>@for (word of piece.words; track $index) {<span class="w" [class.num]="word.num" [style.--w]="piece.from + $index">{{ word.text }}</span>}</b>
        } @else {
          @for (word of piece.words; track $index) {<span class="w" [class.num]="word.num" [style.--w]="piece.from + $index">{{ word.text }}</span>}
        }
      }
    </ng-template>
  `,
  styles: `
    /* Calm and monochrome: the text colour for what matters, greys for the rest; no gradients or glows. */
    :host { --ai-a: var(--text); --ai-b: var(--text); --ai-c: var(--text-muted); --ai-grad: var(--text); display: flex; flex-direction: column; flex: 1; min-height: 0; }
    .chat { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 8px; }
    .thread { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 22px; padding: 28px max(16px, calc((100% - 780px) / 2)) 16px; scroll-behavior: smooth; -webkit-mask-image: linear-gradient(to bottom, transparent, #000 18px, #000 calc(100% - 18px), transparent); mask-image: linear-gradient(to bottom, transparent, #000 18px, #000 calc(100% - 18px), transparent); }
    .note { margin: auto; font-size: 0.875rem; color: var(--text-muted); }
    .empty { margin: auto; width: 100%; max-width: 640px; display: flex; flex-direction: column; align-items: center; gap: 12px; text-align: center; padding: 24px 0; }
    .empty h2 { margin: 6px 0 0; font-size: 1.625rem; font-weight: 600; letter-spacing: -0.03em; line-height: 1.25; text-wrap: balance; }
    .empty p { margin: 0; font-size: 0.9375rem; line-height: 1.55; color: var(--text-muted); }
    .empty > * { animation: ai-rise 0.55s var(--ease) backwards; }
    .empty > .logo { animation: ai-pop 0.6s var(--ease-spring) backwards; }
    .empty > :nth-child(2) { animation-delay: 0.08s; }
    .empty > :nth-child(3) { animation-delay: 0.16s; }
    .empty > :nth-child(4) { animation-delay: 0.24s; }
    .empty.hello > .cards { animation: none; }
    .glow-text { color: var(--text-muted); }
    .cards { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; width: 100%; margin-top: 18px; }
    .card-q { display: flex; align-items: center; gap: 12px; padding: 14px 14px 14px 16px; border: var(--hairline) solid var(--border); border-radius: 16px; background: var(--surface-solid); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05); font: inherit; font-size: 0.875rem; font-weight: 500; text-align: left; color: var(--text); cursor: pointer; transition: transform 0.25s var(--ease), box-shadow 0.25s var(--ease), border-color 0.25s var(--ease); animation: ai-rise 0.55s var(--ease) backwards; animation-delay: calc(0.3s + var(--i, 0) * 0.07s); }
    .card-q:hover { transform: translateY(-2px); border-color: var(--border-strong); box-shadow: 0 8px 20px rgba(24, 28, 44, 0.07); }
    .card-q:active { transform: translateY(0) scale(0.98); }
    .card-icon { flex: none; display: grid; place-items: center; width: 32px; height: 32px; border-radius: 10px; background: var(--fill); color: var(--text-muted); transition: background 0.2s, color 0.2s; }
    .card-q:hover .card-icon { background: var(--text); color: var(--surface-solid); }
    .card-text { flex: 1; min-width: 0; }
    .card-go { flex: none; display: inline-flex; color: var(--text-muted); opacity: 0; transform: translateX(-6px); transition: opacity 0.2s, transform 0.25s var(--ease); }
    .card-q:hover .card-go { opacity: 1; transform: none; }
    /* The logo: a plain tile with a hairline, the sparkle in the text colour. */
    .logo { display: grid; place-items: center; width: 52px; height: 52px; border: var(--hairline) solid var(--border); border-radius: 16px; background: var(--surface-solid); color: var(--text); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05), 0 6px 16px rgba(24, 28, 44, 0.06); }
    .logo app-icon { display: inline-flex; }
    .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
    .chips { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 6px; }
    .chip { padding: 7px 14px; border: var(--hairline) solid var(--border); border-radius: 999px; background: var(--surface-solid); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05); font: inherit; font-size: 0.8125rem; color: var(--text); cursor: pointer; }
    .chip:hover { border-color: var(--accent); color: var(--accent); }
    .msg { display: flex; gap: 12px; width: 100%; }
    .msg.user { align-self: flex-end; width: auto; max-width: 80%; transform-origin: 100% 100%; animation: ai-bubble 0.45s var(--ease-spring) backwards; }
    .msg.user p { margin: 0; padding: 10px 16px; border-radius: 20px 20px 6px 20px; background: var(--fill); color: var(--text); font-size: 0.9375rem; line-height: 1.5; }
    .msg.bot { animation: ai-rise 0.5s var(--ease) 0.1s backwards; }
    .msg.settled { animation: none; }
    .avatar { position: relative; overflow: visible; flex: none; display: grid; place-items: center; width: 30px; height: 30px; margin-top: 2px; border: var(--hairline) solid var(--border); border-radius: 50%; background: var(--surface-solid); color: var(--text); }
    /* Thinking: a slow, soft halo round the avatar (no spinning ring). */
    .avatar.thinking { animation: ai-breathe 2.4s ease-in-out infinite; }
    .avatar.thinking app-icon { display: inline-flex; animation: ai-fade 2.4s ease-in-out infinite; }
    .bot-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
    /* The answer: the main thing, in full-size type; lists, labels and numbers set out to read at a glance. */
    .said { font-size: 1rem; line-height: 1.65; color: var(--text); }
    .blocks { display: flex; flex-direction: column; gap: 10px; }
    .blocks p, .blocks h4 { margin: 0; }
    .blocks h4 { margin-top: 4px; font-size: 1rem; font-weight: 650; letter-spacing: -0.01em; }
    .said b, .said .lead { font-weight: 650; }
    .said .num { font-weight: 600; font-variant-numeric: tabular-nums; }
    .list { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 4px; }
    .list > li { display: flex; align-items: baseline; gap: 10px; }
    .mark { flex: none; min-width: 14px; text-align: right; color: var(--text-muted); font-size: 0.875rem; font-variant-numeric: tabular-nums; }
    ul.list .mark::before { content: ''; display: inline-block; width: 5px; height: 5px; border-radius: 50%; background: var(--text-muted); transform: translateY(-2px); }
    .list:not(.kv) .lead { margin-right: 0; }
    /* Mostly labelled lines ("Plot A1: …"): a small table, the labels in a column. */
    .list.kv { display: grid; grid-template-columns: fit-content(40%) minmax(0, 1fr); column-gap: 0; padding: 2px 16px; border: var(--hairline) solid var(--border); border-radius: 14px; background: var(--surface-solid); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04); }
    ol.list.kv { grid-template-columns: auto fit-content(40%) minmax(0, 1fr); }
    .list.kv > li { display: contents; }
    .list.kv > li > * { padding: 8px 0; border-top: var(--hairline) solid var(--border); }
    .list.kv > li:first-child > * { border-top: 0; }
    ul.list.kv .mark { display: none; }
    .list.kv .mark { min-width: 0; }
    .list.kv > li > .rest { padding-left: 18px; }
    ol.list.kv > li > .lead { padding-left: 12px; }
    .list.kv > li > .rest.wide { grid-column: span 2; padding-left: 0; }
    ol.list.kv > li > .rest.wide { padding-left: 12px; }
    /* A new answer comes in word by word, each word out of a blur. */
    .reveal .w { animation: ai-word 0.55s var(--ease) backwards; animation-delay: calc(min(var(--w), 220) * 16ms); }
    .refs.after { animation: ai-rise 0.45s var(--ease) backwards; animation-delay: calc(min(var(--n), 220) * 16ms + 0.25s); }
    /* The step it is on: grey text with a light sweeping over it. */
    .shimmer { background: linear-gradient(90deg, var(--text-muted) 0 38%, var(--text) 50%, var(--text-muted) 62% 100%); background-size: 200% auto; -webkit-background-clip: text; background-clip: text; color: transparent; animation: ai-flow 2.2s linear infinite; }
    /* Faint lines where the answer will come. */
    .ghost { display: flex; flex-direction: column; gap: 10px; margin-top: 8px; animation: ai-rise 0.4s var(--ease) backwards; animation-delay: calc(var(--steps, 2) * 0.1s); }
    .ghost i { display: block; height: 9px; border-radius: 5px; background: linear-gradient(90deg, var(--fill) 0 35%, color-mix(in srgb, var(--fill) 35%, transparent) 50%, var(--fill) 65% 100%); background-size: 200% 100%; animation: ai-flow 1.8s linear infinite; }
    .ghost i:nth-child(1) { width: 94%; }
    .ghost i:nth-child(2) { width: 82%; }
    .ghost i:nth-child(3) { width: 56%; }
    .live > li { animation: ai-rise 0.35s var(--ease) backwards; animation-delay: calc(var(--i, 0) * 0.1s); }
    .live .detail { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    /* How the app found it: one small grey line over the answer; a click opens the steps under it. */
    .steps { align-self: flex-start; max-width: 100%; margin: 2px 0 -2px; }
    .steps > summary { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; padding: 3px 10px 3px 6px; white-space: nowrap; border-radius: 999px; cursor: pointer; list-style: none; font-size: 0.75rem; font-weight: 500; color: var(--text-muted); transition: background 0.15s, color 0.15s; }
    .steps > summary::-webkit-details-marker { display: none; }
    .steps > summary:hover, .steps[open] > summary { background: var(--fill); color: var(--text); }
    .steps > summary > span:not(.flag) { overflow: hidden; text-overflow: ellipsis; }
    .steps .chev { display: inline-flex; transition: transform 0.2s var(--ease); }
    .steps[open] .chev { transform: rotate(90deg); }
    .steps[open] > ol { animation: ai-rise 0.3s var(--ease); }
    .steps > ol { margin: 8px 0 6px; padding: 2px 0 2px 2px; }
    .flag { display: inline-flex; align-items: center; gap: 4px; margin-left: 2px; padding: 1px 8px; border-radius: 999px; background: var(--warning-soft); color: var(--warning); font-size: 0.75rem; font-weight: 600; }
    .trail { margin: 0; list-style: none; display: flex; flex-direction: column; gap: 9px; }
    .trail > li { display: flex; gap: 8px; min-width: 0; }
    .tick { flex: none; display: grid; place-items: center; width: 14px; height: 18px; color: var(--text-muted); opacity: 0.75; }
    li.warn > .tick { color: var(--warning); opacity: 1; }
    .spinner { width: 11px; height: 11px; border: 1.5px solid color-mix(in srgb, var(--text-muted) 30%, transparent); border-top-color: var(--text-muted); border-radius: 50%; animation: ai-spin 0.9s linear infinite; }
    .live { padding: 0; }
    .step { display: flex; flex-direction: column; gap: 2px; min-width: 0; font-size: 0.75rem; color: var(--text-muted); }
    .step b { font-weight: 600; color: var(--text); }
    .detail { color: var(--text-muted); line-height: 1.45; }
    .call { display: block; align-self: flex-start; max-width: 100%; margin: 2px 0; padding: 3px 8px; border-radius: 6px; background: var(--fill); font: 0.6875rem/1.45 var(--mono); color: var(--text-muted); overflow-wrap: anywhere; }
    .call .fn { color: var(--text); font-weight: 700; margin-right: 4px; }
    .refs { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 2px; }
    .refs-label { font-family: var(--mono); font-size: 0.625rem; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--text-muted); }
    .ref { display: inline-flex; align-items: center; gap: 8px; max-width: 100%; padding: 5px 12px 5px 6px; border: var(--hairline) solid var(--border); border-radius: 999px; background: var(--surface-solid); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05); color: var(--text); text-decoration: none; }
    .ref:hover { border-color: var(--border-strong); }
    .ref-n { flex: none; display: grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; background: var(--fill); color: var(--text-muted); font-size: 0.6875rem; font-weight: 700; }
    .ref-text { display: flex; flex-direction: column; min-width: 0; line-height: 1.25; }
    .ref-text b { font-size: 0.75rem; font-weight: 600; }
    .ref-text small { font-size: 0.6875rem; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .step ul { margin: 2px 0 0; padding-left: 14px; color: var(--text-muted); line-height: 1.5; }
    .step ul.warn { color: var(--warning); }
    .records summary { cursor: pointer; font-size: 0.6875rem; color: var(--accent); margin-top: 2px; }
    .records pre { max-height: 240px; overflow: auto; margin: 6px 0 0; padding: 8px 10px; border-radius: 8px; background: var(--fill); font: 0.6875rem/1.5 var(--mono); white-space: pre-wrap; color: var(--text); }
    /* The box: a hairline at rest; typing in it or waiting for an answer, a gradient edge runs round it. */
    .composer { position: relative; isolation: isolate; overflow: hidden; display: flex; align-items: center; gap: 8px; width: min(780px, calc(100% - 32px)); margin: 0 auto; padding: 8px 8px 8px 22px; border: 0; border-radius: 28px; background: var(--border); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05), 0 8px 24px rgba(24, 28, 44, 0.08); transition: box-shadow 0.3s var(--ease), transform 0.3s var(--ease); }
    .composer::before { content: ''; position: absolute; z-index: -2; left: 50%; top: 50%; width: 140%; aspect-ratio: 1; background: conic-gradient(from 0deg, var(--ai-a), var(--ai-b), var(--ai-c), var(--ai-a)); opacity: 0; transform: translate(-50%, -50%); transition: opacity 0.35s var(--ease); animation: ai-ring 3.5s linear infinite paused; }
    .composer::after { content: ''; position: absolute; z-index: -1; inset: var(--hairline); border-radius: inherit; background: var(--surface-solid); transition: inset 0.25s var(--ease); }
    .composer::before { display: none; }
    .composer:focus-within, .composer.busy { background: var(--border-strong); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05), 0 10px 28px rgba(24, 28, 44, 0.1); }
    .composer input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; font: inherit; font-size: 1rem; color: var(--text); padding: 10px 0; }
    .send { flex: none; display: grid; place-items: center; width: 40px; height: 40px; border: 0; border-radius: 50%; background: var(--text); color: var(--surface-solid); cursor: pointer; transition: transform 0.3s var(--ease-spring), opacity 0.25s, box-shadow 0.25s; }
    .send.ready { animation: ai-pop 0.4s var(--ease-spring); }
    .send.ready:hover { transform: scale(1.08); }
    .send.ready:active { transform: scale(0.92); }
    .send:disabled { opacity: 0.18; cursor: default; }
    .composer.busy .send { opacity: 0.9; }
    .send-spin { width: 16px; height: 16px; border: 2px solid color-mix(in srgb, var(--surface-solid) 35%, transparent); border-top-color: var(--surface-solid); border-radius: 50%; animation: ai-spin 0.8s linear infinite; }
    .under { display: flex; align-items: center; width: min(780px, calc(100% - 32px)); margin: -2px auto 0; padding: 0 6px; }
    .under:empty { display: none; }
    .foot { text-align: center; font-size: 0.6875rem; color: var(--text-muted); padding: 0 16px 10px; opacity: 0.85; }
    @media (max-width: 700px) { .cards { grid-template-columns: 1fr; } }
    @keyframes ai-rise { from { opacity: 0; transform: translateY(12px); } }
    @keyframes ai-bubble { from { opacity: 0; transform: translateY(10px) scale(0.92); } }
    @keyframes ai-pop { 0% { opacity: 0; transform: scale(0.6); } 60% { opacity: 1; transform: scale(1.06); } 100% { transform: scale(1); } }
    @keyframes ai-float { 50% { transform: translateY(-6px); } }
    @keyframes ai-spin { to { transform: rotate(1turn); } }
    @keyframes ai-ring { from { transform: translate(-50%, -50%) rotate(0turn); } to { transform: translate(-50%, -50%) rotate(1turn); } }
    @keyframes ai-twinkle { 0%, 100% { transform: scale(1) rotate(0deg); } 50% { transform: scale(1.14) rotate(12deg); } }
    @keyframes ai-flow { to { background-position: -200% 0; } }
    @keyframes ai-word { from { opacity: 0; filter: blur(6px); } }
    @keyframes ai-breathe { 50% { box-shadow: 0 0 0 5px color-mix(in srgb, var(--ai-a) 12%, transparent), 0 4px 12px color-mix(in srgb, var(--ai-a) 20%, transparent); } }
    @keyframes ai-fade { 50% { opacity: 0.55; } }
  `,
})
export class AssistantAsk {
  readonly assistant = inject(Assistant);
  readonly sheets = input.required<SheetWithRows[]>();
  readonly macId = input.required<number>();
  readonly macName = input('this MAC');

  readonly question = signal('');
  /** The question being answered now, with what the app found for it. */
  readonly pending = signal<{ question: string; rag: Rag } | null>(null);
  readonly turns = computed(() => this.assistant.turns(this.macId()));
  /** The answer that just came in: it is written out word by word (an answer opened later is shown at once). */
  readonly fresh = signal<Turn | null>(null);
  /** Whether that answer was waited for: its question is already on screen, so it doesn't come in again. */
  readonly waited = signal(false);
  private readonly thread = viewChild<ElementRef<HTMLElement>>('thread');

  /** The latest day the data has records on (not after today): an example for the box. */
  readonly latest = computed(() => {
    const today = todayIso();
    let latest = '';
    for (const sheet of this.sheets()) {
      const column = sheet.columns.find((item) => item.type === 'date');
      if (!column) continue;
      for (const row of sheet.rows) {
        const day = String(row.data[column.key] ?? '').slice(0, 10);
        if (isIsoDate(day) && day <= today && day > latest) latest = day;
      }
    }
    return latest;
  });
  readonly example = computed(() => (this.latest() ? `${Number(this.latest().slice(8, 10))} ${MONTHS[Number(this.latest().slice(5, 7)) - 1] ?? ''}` : 'yesterday'));
  readonly samples = computed(() => {
    const day = this.latest();
    const base = [
      { text: 'How many plots are in each zone?', icon: 'grid' },
      { text: 'Total harvest yield per zone', icon: 'chart' },
      { text: 'Does anything not fit?', icon: 'alert' },
    ];
    return day ? [{ text: `What happened on ${formatDate(day)}?`, icon: 'calendar' }, ...base] : base;
  });

  private readonly stepCache = new WeakMap<Turn, Step[]>();

  constructor() {
    void this.assistant.refresh();
    // The newest message comes into view as it is added.
    effect(() => {
      this.turns();
      this.pending();
      const element = this.thread()?.nativeElement;
      if (element) untracked(() => setTimeout(() => element.scrollTo({ top: element.scrollHeight }), 0));
    });
  }

  steps(turn: Turn): Step[] {
    let steps = this.stepCache.get(turn);
    if (!steps) this.stepCache.set(turn, (steps = stepsOf(turn)));
    return steps;
  }

  /** The answer laid out (lists, labels, bold), word by word for the reveal. */
  answerOf(turn: Turn): Answer {
    let answer = this.answerCache.get(turn);
    if (!answer) this.answerCache.set(turn, (answer = answerBlocks(turn.answer)));
    return answer;
  }
  private readonly answerCache = new WeakMap<Turn, Answer>();

  /** The closed line over an answer: how many queries, records and seconds it took. */
  summaryOf(turn: Turn): string {
    const { queries, records } = turn.rag;
    const parts = [queries.length ? `Ran ${queries.length} quer${queries.length === 1 ? 'y' : 'ies'}` : 'How I looked'];
    if (records) parts.push(`${records} record${records === 1 ? '' : 's'}`);
    if (turn.seconds !== null) parts.push(`${turn.seconds.toFixed(1)} s`);
    return parts.join(' · ');
  }

  /** The answers whose "how I found it" is open: each opens and closes on its own (kept while the app is open, not saved). */
  readonly opened = signal<ReadonlySet<Turn>>(new Set());
  setOpen(turn: Turn, open: boolean) {
    if (this.opened().has(turn) === open) return;
    this.opened.update((opened) => {
      const next = new Set(opened);
      if (open) next.add(turn);
      else next.delete(turn);
      return next;
    });
  }

  gb() {
    return `${((this.assistant.status()?.downloadBytes ?? 0) / 1024 ** 3).toFixed(1)} GB`;
  }

  pick(sample: string) {
    this.question.set(sample);
    void this.ask();
  }

  async ask() {
    const question = this.question().trim();
    if (!question || this.assistant.busy()) return;
    const rag = runRag(question, this.sheets(), todayIso(), this.turns().at(-1)?.rag.carry ?? null);
    this.question.set('');
    // Nothing for the model to put into words: the app answers itself.
    if (rag.direct) {
      this.answered({ question, answer: rag.direct, rag, seconds: null }, false);
      return;
    }
    this.pending.set({ question, rag });
    const began = performance.now();
    const text = await this.assistant.ask(this.macId(), withHistory(this.turns(), rag.context), question);
    this.pending.set(null);
    if (text) this.answered({ question, answer: text, rag, seconds: (performance.now() - began) / 1000 }, true);
    else this.question.set(question);
  }

  private answered(turn: Turn, waited: boolean) {
    this.fresh.set(turn);
    this.waited.set(waited);
    this.assistant.addTurn(this.macId(), turn);
  }
}

/** How many earlier exchanges the model is reminded of, and how much of each answer. */
const HISTORY_TURNS = 2;
const HISTORY_CHARS = 300;

/** The query results the model reads, with the last exchanges before them, so a follow-up ("tell me in detail") is answered as part of the conversation. */
export function withHistory(turns: readonly Turn[], context: string): string {
  const recent = turns.slice(-HISTORY_TURNS);
  if (!recent.length) return context;
  const said = recent.map((turn) => `Q: ${turn.question}\nA: ${turn.answer.length > HISTORY_CHARS ? `${turn.answer.slice(0, HISTORY_CHARS)}…` : turn.answer}`).join('\n');
  return `THE CONVERSATION SO FAR (the question below may follow on from it):\n${said}\n\n${context}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
