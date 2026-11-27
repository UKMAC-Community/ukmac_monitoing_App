import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  input,
  output,
  signal,
} from '@angular/core';

import type { KpiVisual } from '@core/models';
import { sectionPalette } from '@shared/map/zone-layout';
import { BAD_COLOR, formatNumber, GOOD_COLOR, KPI_PALETTE, seriesColour, type ChartPoint, type ChartSeries } from './dashboard-model';

const HEIGHT = 230;
const MAX_GROUPS = 12;
/** How round a bar's end is: the same on every column, stack and bar. */
const BAR_ROUND = 5;
/** The charts drawn so far, so each gives its outlines a name of its own. */
let chartCount = 0;

/** Dark writing on a light colour, white on a dark one. */
function inkOn(hex: string): string {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) return '#1d1d1f';
  const value = parseInt(match[1], 16);
  const [r, g, b] = [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.52 ? '#1f1f1f' : '#ffffff';
}
/** A timeline's room for each day: enough to name it ("05/09/2026"). */
const DAY_SLOT = 76;
/** Fitted on a page (`fit`), each day's number is written over its column only when its place is this wide (px); a name, every so many days to fit one in this. */
const VALUE_SLOT = 40;
const NAME_ROOM = 58;

/** A timeline's days as named under them: "05/09", with the year too on the first and where it changes; a group not a day keeps its name. */
function dayNames(points: readonly ChartPoint[]): string[] {
  let year = '';
  return points.map((point) => {
    const iso = point.key && /^\d{4}-\d{2}-\d{2}$/.test(point.key) ? point.key : null;
    if (!iso) return point.label;
    const name = `${iso.slice(8, 10)}/${iso.slice(5, 7)}${iso.slice(0, 4) !== year ? `/${iso.slice(0, 4)}` : ''}`;
    year = iso.slice(0, 4);
    return name;
  });
}

/** The bars a bar chart shows before the rest fold into one row. */
const BAR_TOP = 5;

/** A nice round top for an axis: 1, 2, 2.5 or 5 × a power of ten. */
function niceMax(value: number) {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((n) => n * power >= value)!;
  const rounded = step * power;
  return Number.isFinite(rounded) ? rounded : value;
}

/**
 * A value axis from 0 to just over `max`: about four steps, each 1, 2, 2.5 or 5 times a power of ten, so the lines read 0, 10K, 20K, 30K
 * (not 0, 12,500, 25,000, 37,500, 50,000 for a largest value of 26,445), and the top is the first step at or over the largest value.
 */
export function axisScale(max: number): { top: number; ticks: number[] } {
  if (!(max > 0) || !Number.isFinite(max)) return { top: 1, ticks: [0, 0.25, 0.5, 0.75, 1] };
  const rough = max / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  // From 1 to 10 a step stays a whole number (0, 2, 4 … 10), so every line is written exactly: 2.5 steps were shown rounded (0, 3, 5, 8, 10).
  const step =
    power === 1
      ? [1, 2, 5, 10].find((candidate) => Math.ceil(max / candidate - 1e-9) <= 6)!
      : [1, 2, 2.5, 5, 10].map((m) => m * power).find((candidate) => candidate >= rough * (1 - 1e-9))!;
  const count = Math.max(1, Math.ceil(max / step - 1e-9));
  // Each tick worked out from its count (not added up step by step), rounded clear of float dust: 0.1 × 3 is 0.3.
  const ticks = Array.from({ length: count + 1 }, (_, index) => Number((index * step).toPrecision(12)));
  return { top: ticks[count], ticks };
}

/** A number written short: 200K, 91.5K, 1.2M (`digits` after the point at most); its whole value is in the tip. */
export function compactNumber(value: number, digits = 1): string {
  return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: digits }).format(value);
}

/** A value axis's label: short (50K, 1.5M) from 10,000 up, so the numbers stay narrow; smaller ones as they are. */
function tickLabel(value: number, top: number): string {
  return top >= 10_000 ? compactNumber(value) : formatNumber(value, top < 4 ? 2 : 0);
}

/** About how wide a column's value label is (11px, bold, figures of one width), in pixels. */
export function valueWidth(text: string): number {
  let width = 0;
  for (const char of text) width += /\d/.test(char) ? 6.6 : /[.,]/.test(char) ? 3.2 : 7.4;
  return width;
}

/**
 * The value labels over a chart's columns, `slot` apart, each at its column's top `ys` (NaN: a column with no label): written in full
 * when no two neighbours' labels meet (side by side at about the same height); else all of them short (91.5K), or shorter (92K); or null
 * when even those meet, the tip still telling each. One way for the whole chart, so the numbers read alike.
 */
export function valueLabels(values: readonly number[], ys: readonly number[], slot: number, full: (value: number) => string): string[] | null {
  // Whole thousands only from 10,000 up (92K for 91,520); under that one place stays (2.6K, not 3K for 2,6xx).
  const ways = [full, (value: number) => compactNumber(value, 1), (value: number) => compactNumber(value, value >= 10_000 ? 0 : 1)];
  for (const way of ways) {
    const texts = values.map(way);
    const widths = texts.map(valueWidth);
    const meet = texts.some((_, index) => index > 0 && Math.abs(ys[index] - ys[index - 1]) < 13 && (widths[index] + widths[index - 1]) / 2 + 4 > slot);
    if (!meet && widths.every((width) => width <= slot * 2)) return texts;
  }
  return null;
}

function short(label: string, length: number) {
  return label.length > length ? `${label.slice(0, length - 1)}…` : label;
}

/** Charts that read in the order the groups come (a trend), so they keep every group instead of the largest. */
const IN_ORDER: KpiVisual[] = ['line', 'area', 'waterfall'];

interface Tile {
  key?: string;
  label: string;
  value: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Boxes sized by value, each as square as can be (the squarified treemap) inside `w` × `h`. */
function squarify(items: { key?: string; label: string; value: number }[], w: number, h: number): Tile[] {
  const total = items.reduce((sum, item) => sum + item.value, 0) || 1;
  const nodes = items.map((item) => ({ ...item, area: (item.value / total) * w * h }));
  const out: Tile[] = [];
  let x = 0;
  let y = 0;
  let room = { w, h };
  let row: typeof nodes = [];
  const worst = (cells: typeof nodes, side: number) => {
    const sum = cells.reduce((a, cell) => a + cell.area, 0);
    const big = Math.max(...cells.map((cell) => cell.area));
    const small = Math.min(...cells.map((cell) => cell.area));
    return Math.max((side * side * big) / (sum * sum), (sum * sum) / (side * side * small));
  };
  const place = (cells: typeof nodes) => {
    const sum = cells.reduce((a, cell) => a + cell.area, 0);
    if (room.w >= room.h) {
      const width = sum / room.h;
      let top = y;
      for (const cell of cells) {
        out.push({ key: cell.key, label: cell.label, value: cell.value, x, y: top, w: width, h: cell.area / width });
        top += cell.area / width;
      }
      x += width;
      room = { w: room.w - width, h: room.h };
    } else {
      const height = sum / room.w;
      let left = x;
      for (const cell of cells) {
        out.push({ key: cell.key, label: cell.label, value: cell.value, x: left, y, w: cell.area / height, h: height });
        left += cell.area / height;
      }
      y += height;
      room = { w: room.w, h: room.h - height };
    }
  };
  for (const node of nodes) {
    const side = Math.min(room.w, room.h);
    if (row.length && worst([...row, node], side) > worst(row, side)) {
      place(row);
      row = [node];
    } else {
      row.push(node);
    }
  }
  if (row.length) place(row);
  return out;
}

/** The donut as drawn: a white disc, the ring on it (from `DONUT_IN` to `DONUT_OUT` of the disc's radius), its segments drawn with a stroke of `DONUT_ROUND` so their corners are round, and a gap between them. */
export const DONUT_DISC = 0.97;
/** The labelled donut's biggest radius (px), the room each side of it for its labels, and how far apart the labels of a side keep (two lines each). */
const RING_MAX = 150;
/** With its labels in its slices, a pie takes the room the side labels had: drawn this big at most. */
const RING_INSIDE_MAX = 175;
const RING_LABELS = 150;
const RING_GAP = 36;
export const DONUT_OUT = 0.88;
export const DONUT_IN = 0.55;
export const DONUT_ROUND = 0.1;
const DONUT_GAP = 0.03;
/** The 3D pie: how far it is tilted back (its height over its width, seen from above) and how deep it stands, in its radius. */
export const PIE_TILT = 0.58;
export const PIE_DEPTH = 0.18;

/** A 3D pie slice's top, from angle `start` to `end` (radians), on the tilted unit circle. */
export function tiltedTop(start: number, end: number): string {
  const at = (angle: number) => `${Math.cos(angle).toFixed(4)} ${(Math.sin(angle) * PIE_TILT).toFixed(4)}`;
  if (end - start >= Math.PI * 2 - 0.0001) {
    return `M 1 0 A 1 ${PIE_TILT} 0 1 1 -1 0 A 1 ${PIE_TILT} 0 1 1 1 0 Z`;
  }
  return `M 0 0 L ${at(start)} A 1 ${PIE_TILT} 0 ${end - start > Math.PI ? 1 : 0} 1 ${at(end)} Z`;
}

/** A 3D pie slice's wall: the part of its edge that faces us (angles 0 to π, the front half), dropped by the pie's depth; none for a slice at the back. */
export function tiltedWall(start: number, end: number): string {
  const [a0, a1] = [Math.max(start, 0), Math.min(end, Math.PI)];
  if (a1 <= a0) return '';
  const at = (angle: number, drop = 0) => `${Math.cos(angle).toFixed(4)} ${(Math.sin(angle) * PIE_TILT + drop).toFixed(4)}`;
  return `M ${at(a0)} A 1 ${PIE_TILT} 0 0 1 ${at(a1)} L ${at(a1, PIE_DEPTH)} A 1 ${PIE_TILT} 0 0 0 ${at(a0, PIE_DEPTH)} Z`;
}

/**
 * One segment of the donut ring, from angle `start` to `end` (radians), as a path in the unit circle: the sector pulled in by
 * half the rounding stroke (and half the gap) on every side, so that drawn with a round-joined stroke of `DONUT_ROUND` it has
 * round corners and leaves a gap to its neighbours. A whole ring is two circles; a slice too thin for its gap stays a dot of
 * the stroke.
 */
export function ringPath(start: number, end: number): string {
  const half = DONUT_ROUND / 2;
  const [inner, outer] = [DONUT_IN + half, DONUT_OUT - half];
  const mid = (inner + outer) / 2;
  if (end - start >= Math.PI * 2 - 0.0001) {
    return `M ${outer} 0 A ${outer} ${outer} 0 1 1 ${-outer} 0 A ${outer} ${outer} 0 1 1 ${outer} 0 Z M ${inner} 0 A ${inner} ${inner} 0 1 0 ${-inner} 0 A ${inner} ${inner} 0 1 0 ${inner} 0 Z`;
  }
  // The sides pulled in by the rounding and the gap, measured along the middle of the ring.
  const pull = (half + DONUT_GAP / 2) / mid;
  let [a0, a1] = [start + pull, end - pull];
  if (a1 <= a0) a0 = a1 = (start + end) / 2;
  const at = (radius: number, angle: number) => `${(Math.cos(angle) * radius).toFixed(4)} ${(Math.sin(angle) * radius).toFixed(4)}`;
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M ${at(outer, a0)} A ${outer} ${outer} 0 ${large} 1 ${at(outer, a1)} L ${at(inner, a1)} A ${inner} ${inner} 0 ${large} 0 ${at(inner, a0)} Z`;
}

/** How much of a slice's label is written in it: its name over its share and amount, its name over its share, its share, or nothing (the tip still tells). */
export type InsideFit = 'full' | 'name' | 'share' | 'none';

/** About how wide a line of the chart's writing is, in pixels, at this font size. */
function textWidth(text: string, size: number): number {
  return text.length * size * 0.58;
}

/**
 * What of a slice's label fits in the slice, where it is written: `along` (px) from the middle, the slice `angle` wide (radians) about its
 * `mid`, with `deep` (px) of slice in and out from there; a 3D pie's top is squashed up and down by `squash`. There the slice is about a
 * strip `deep` long out from the middle and its chord wide across; the label, a level box, fits when it is no longer than the strip each
 * way: a slice pointing up or down holds a wide label only if it is wide, one pointing sideways only if it is deep.
 */
export function insideFit(slice: { angle: number; mid: number; along: number; deep: number; squash: number }, name: string, figures: string, share: string): InsideFit {
  const chord = (slice.angle >= Math.PI ? 2 : 2 * Math.sin(slice.angle / 2)) * slice.along;
  const out = Math.abs(Math.cos(slice.mid));
  const across = Math.abs(Math.sin(slice.mid));
  const fits = (width: number, height: number) => {
    // A 3D pie's top is flattened: the label is as tall again on the round top it is written on.
    const tall = height / slice.squash;
    return width * out + tall * across <= slice.deep && width * across + tall * out <= chord;
  };
  if (fits(Math.max(textWidth(name, 12), textWidth(figures, 11)) + 6, 32)) return 'full';
  if (fits(Math.max(textWidth(name, 12), textWidth(share, 11)) + 6, 32)) return 'name';
  if (fits(textWidth(share, 13) + 6, 17)) return 'share';
  return 'none';
}

const FIT_RANK: Record<InsideFit, number> = { none: 0, share: 1, name: 2, full: 3 };

/**
 * Where in a slice its label is written (`at`, a share of the radius `r`) and how much of it fits there. A donut's goes in its ring; a pie's
 * at 0.6 of the way out, or further out where the slice is wider if more of the label fits there (the room in and out shrinking towards the rim).
 */
export function insideSpot(visual: KpiVisual, r: number, angle: number, mid: number, squash: number, name: string, figures: string, share: string): { at: number; fit: InsideFit } {
  if (visual === 'donut') {
    const at = (DONUT_IN + DONUT_OUT) / 2;
    return { at, fit: insideFit({ angle, mid, along: at * r, deep: (DONUT_OUT - DONUT_IN) * r, squash }, name, figures, share) };
  }
  let best = { at: 0.6, fit: 'none' as InsideFit };
  for (const at of [0.6, 0.7, 0.78]) {
    const fit = insideFit({ angle, mid, along: at * r, deep: 2 * Math.min(at - 0.2, 0.96 - at) * r, squash }, name, figures, share);
    if (FIT_RANK[fit] > FIT_RANK[best.fit]) best = { at, fit };
  }
  return best;
}

/** A KPI chart, as Power BI draws its visuals: column, bar, line, pie, 3D pie or donut, in its colours. */
@Component({
  selector: 'app-kpi-chart',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (visual() === 'gauge') {
      @if (gaugeData(); as g) {
        <svg [attr.width]="width()" height="170" role="img" [attr.aria-label]="label()">
          <path [attr.d]="g.track" fill="none" stroke="rgba(60,60,67,0.12)" stroke-width="20" stroke-linecap="round" />
          @if (g.frac > 0) {
            <path class="draw" pathLength="1" [attr.d]="g.arc" fill="none" [attr.stroke]="g.colour" stroke-width="20" stroke-linecap="round" />
          }
          @if (g.goal) {
            <line [attr.x1]="g.goal.x1" [attr.y1]="g.goal.y1" [attr.x2]="g.goal.x2" [attr.y2]="g.goal.y2" stroke="#1d1d1f" stroke-width="2.5" />
          }
          <text class="big-value" [attr.x]="g.cx" [attr.y]="g.cy - 14" text-anchor="middle">{{ g.valueText }}</text>
          @if (g.goal) {
            <text class="axis" [attr.x]="g.cx" [attr.y]="g.cy + 6" text-anchor="middle">Goal: {{ g.goal.text }}</text>
          }
          <text class="axis" [attr.x]="g.cx - g.r" [attr.y]="g.cy + 22" text-anchor="middle">0</text>
          <text class="axis" [attr.x]="g.cx + g.r" [attr.y]="g.cy + 22" text-anchor="middle">{{ g.maxText }}</text>
        </svg>
      }
    } @else if (!points().length) {
      <p class="none">No rows to chart yet.</p>
    } @else if (round() && labelled()) {
      <!-- A pie, a donut or a 3D pie as big as the tile allows, each slice's label on a fine line to it: a dot in its colour and its name,
           and under the name its share and amount. The donut says what it adds up to in its hole, the others under them. -->
      <svg class="pie" [attr.width]="width()" [attr.height]="ring().height" [attr.viewBox]="'0 0 ' + width() + ' ' + ring().height" role="img" [attr.aria-label]="label()">
        <g [attr.transform]="'translate(' + ring().cx + ' ' + ring().cy + ') scale(' + ring().r + ')'">
          @switch (visual()) {
            @case ('donut') {
              <!-- A rounded donut with a gap between its segments. -->
              <circle class="donut-disc" r="0.97" fill="#fff" />
              <g class="spin-in">
                @for (item of ring().items; track item.label; let i = $index) {
                  <path class="mark pick slice" [class.lit]="lit(item.key)" [style.--dx]="cos(item.mid) * 0.045" [style.--dy]="sin(item.mid) * 0.045" [attr.d]="item.ring" [attr.fill]="sliceColour(item.label, i)" [attr.stroke]="sliceColour(item.label, i)" [attr.stroke-width]="ringRound" stroke-linejoin="round" [class.hit]="hit(item.key)" [class.dim]="dim(item.key)" (click)="choose(item, $event)" (mousemove)="showTip($event, item.label, [{ value: format(item.value) + ' · ' + item.share + '%' }])" (mouseleave)="hideTip()" />
                }
              </g>
            }
            @case ('pie3d') {
              <!-- A pie tilted back, standing on its soft shadow: each slice's top, and its wall in a darker shade where it faces us. -->
              <ellipse class="pie-shadow" cx="0" [attr.cy]="tilt + depth - 0.03" rx="0.9" [attr.ry]="tilt * 0.18" />
              <g class="rise-in">
                @for (item of ring().items; track item.label; let i = $index) {
                  <g class="mark pick slice" [class.lit]="lit(item.key)" [style.--dx]="cos(item.mid) * 0.045" [style.--dy]="sin(item.mid) * 0.045 * tilt" [class.hit]="hit(item.key)" [class.dim]="dim(item.key)" (click)="choose(item, $event)" (mousemove)="showTip($event, item.label, [{ value: format(item.value) + ' · ' + item.share + '%' }])" (mouseleave)="hideTip()">
                    @if (item.wall) {
                      <path [attr.d]="item.wall" [style.fill]="wallColour(item.label, i)" [style.stroke]="wallColour(item.label, i)" stroke-width="0.004" stroke-linejoin="round" />
                    }
                    <path [attr.d]="item.top" [attr.fill]="sliceColour(item.label, i)" stroke="#fff" stroke-width="0.01" stroke-linejoin="round" />
                  </g>
                }
              </g>
            }
            @default {
              <!-- A full pie, its slices parted by a fine white line. -->
              <circle class="donut-disc" r="1" fill="#fff" />
              <g class="spin-in">
                @for (item of ring().items; track item.label; let i = $index) {
                  <path class="mark pick slice" [class.lit]="lit(item.key)" [style.--dx]="cos(item.mid) * 0.045" [style.--dy]="sin(item.mid) * 0.045" [attr.d]="item.path" [attr.fill]="sliceColour(item.label, i)" stroke="#fff" stroke-width="0.012" stroke-linejoin="round" [class.hit]="hit(item.key)" [class.dim]="dim(item.key)" (click)="choose(item, $event)" (mousemove)="showTip($event, item.label, [{ value: format(item.value) + ' · ' + item.share + '%' }])" (mouseleave)="hideTip()" />
                }
              </g>
            }
          }
        </g>
        @if (inside()) {
          <!-- Labels inside: each slice's name, and under it its share and amount, written in the slice; a slice with room for less says
               less (its name and share, or its share), and one with no room for its name is named under the pie. -->
          @for (item of ring().items; track item.label; let i = $index) {
            @switch (item.fit) {
              @case ('full') {
                <text class="in-label late" text-anchor="middle" [attr.fill]="inkOf(item.label, i)" [class.dim]="dim(item.key)" [class.recede]="receded(item.label)">
                  <tspan class="in-name" [attr.x]="item.spot.x" [attr.y]="item.spot.y - 3">{{ item.name }}</tspan>
                  <tspan class="in-figures" [attr.x]="item.spot.x" [attr.y]="item.spot.y + 12"><tspan class="in-pct">{{ item.pct }}%</tspan> · {{ item.amount }}</tspan>
                </text>
              }
              @case ('name') {
                <text class="in-label late" text-anchor="middle" [attr.fill]="inkOf(item.label, i)" [class.dim]="dim(item.key)" [class.recede]="receded(item.label)">
                  <tspan class="in-name" [attr.x]="item.spot.x" [attr.y]="item.spot.y - 3">{{ item.name }}</tspan>
                  <tspan class="in-figures in-pct" [attr.x]="item.spot.x" [attr.y]="item.spot.y + 12">{{ item.pct }}%</tspan>
                </text>
              }
              @case ('share') {
                <text class="pie-percent late" [attr.x]="item.spot.x" [attr.y]="item.spot.y" text-anchor="middle" dominant-baseline="middle" [attr.fill]="inkOf(item.label, i)" [class.dim]="dim(item.key)" [class.recede]="receded(item.label)">{{ item.pct }}%</text>
              }
            }
          }
        } @else {
        <!-- The share of each big slice, in it (a donut's ring is too thin for it). -->
        @if (visual() !== 'donut') {
          @for (item of ring().items; track item.label; let i = $index) {
            @if (item.fraction >= 0.05) {
              <text class="pie-percent late" [attr.x]="item.inside.x" [attr.y]="item.inside.y" text-anchor="middle" dominant-baseline="middle" [attr.fill]="inkOf(item.label, i)" [class.dim]="dim(item.key)" [class.recede]="receded(item.label)">{{ item.pct }}%</text>
            }
          }
        }
        @for (item of ring().items; track item.label; let i = $index) {
          <g class="late" [class.hit]="hit(item.key)" [class.dim]="dim(item.key)" [class.recede]="receded(item.label)">
            <polyline class="ring-leader" [attr.points]="item.leader" fill="none" />
            <g (click)="choose(item, $event)" (mousemove)="showTip($event, item.label, [{ value: format(item.value) + ' · ' + item.share + '%' }])" (mouseleave)="hideTip()">
              <circle class="ring-key" [attr.cx]="item.dot.x" [attr.cy]="item.dot.y" r="3.5" [attr.fill]="sliceColour(item.label, i)" />
              <text class="ring-name" [attr.x]="item.text.x" [attr.y]="item.text.y" [attr.text-anchor]="item.text.anchor">{{ item.name }}</text>
              <text class="ring-figures" [attr.x]="item.text.x" [attr.y]="item.text.y + 15" [attr.text-anchor]="item.text.anchor"><tspan class="ring-pct">{{ item.pct }}%</tspan><tspan class="ring-sep" dx="5">·</tspan><tspan class="ring-amount" dx="5">{{ item.amount }}</tspan></text>
            </g>
          </g>
        }
        }
        @if (visual() === 'donut') {
          <!-- What the segments add up to, in the hole. -->
          <text class="donut-total" [attr.x]="ring().cx" [attr.y]="ring().cy + ring().r * 0.02" text-anchor="middle" [style.font-size.px]="ring().r * 0.2">{{ format(donutTotal()) }}</text>
          <text class="donut-caption" [attr.x]="ring().cx" [attr.y]="ring().cy + ring().r * 0.2" text-anchor="middle" [style.font-size.px]="ring().r * 0.09">Total</text>
        } @else {
          <!-- What the slices add up to, under the pie. -->
          <text class="pie-total late" [attr.x]="ring().cx" [attr.y]="ring().totalY" text-anchor="middle"><tspan class="donut-caption">Total</tspan><tspan dx="6">{{ format(donutTotal()) }}</tspan></text>
        }
      </svg>
      @if (inside() && thinSlices().length) {
        <!-- The slices with no room for their name in them, named under the pie. -->
        <ul class="in-rest late" aria-label="Small slices">
          @for (item of thinSlices(); track item.label) {
            <li [class.hit]="hit(item.key)" [class.dim]="dim(item.key)" [class.recede]="receded(item.label)" (click)="choose(item, $event)">
              <span class="dot" [style.background]="sliceColour(item.label, item.index)"></span>
              <span class="in-rest-name">{{ item.name }}</span>
              <b>{{ item.pct }}%</b>
              <span class="in-amount">{{ item.amount }}</span>
            </li>
          }
        </ul>
      }
    } @else if (visual() === 'pie' || visual() === 'donut' || visual() === 'pie3d') {
      <div class="round">
        <svg [attr.width]="pieSize" [attr.height]="pieSize" [attr.viewBox]="'0 0 ' + pieSize + ' ' + pieSize" role="img" [attr.aria-label]="label()">
          <g [attr.transform]="'translate(' + pieSize / 2 + ' ' + pieSize / 2 + ') scale(' + pieSize / 2 + ')'">
            @if (visual() === 'donut') {
              <circle class="donut-disc" r="0.97" fill="#fff" />
            }
            <g class="spin-in">
              @for (slice of slices(); track slice.label; let i = $index) {
                <path class="mark pick slice" [class.lit]="lit(slice.key)" [style.--dx]="cos(slice.mid) * 0.045" [style.--dy]="sin(slice.mid) * 0.045" [attr.d]="visual() === 'donut' ? slice.ring : slice.path" [attr.fill]="sliceColour(slice.label, i)" [attr.stroke]="visual() === 'donut' ? sliceColour(slice.label, i) : '#fff'" [attr.stroke-width]="visual() === 'donut' ? ringRound : 0.012" stroke-linejoin="round" [class.hit]="hit(slice.key)" [class.dim]="dim(slice.key)" (click)="choose(slice, $event)" (mousemove)="showTip($event, slice.label, [{ value: format(slice.value) + ' · ' + slice.share + '%' }])" (mouseleave)="hideTip()" />
              }
            </g>
          </g>
          <!-- The donut says what it adds up to in its hole. -->
          @if (visual() === 'donut') {
            <text class="donut-total" [attr.x]="pieSize / 2" [attr.y]="pieSize / 2 - 2" text-anchor="middle" [style.font-size.px]="pieSize * 0.13">{{ format(donutTotal()) }}</text>
            <text class="donut-caption" [attr.x]="pieSize / 2" [attr.y]="pieSize / 2 + pieSize * 0.09" text-anchor="middle" [style.font-size.px]="pieSize * 0.058">Total</text>
          }
          <!-- The share of each big slice, in it (the small ones are in the list). -->
          @if (visual() !== 'donut') {
            @for (slice of slices(); track slice.label; let i = $index) {
              @if (slice.fraction >= 0.07) {
                <text class="pie-percent late" [attr.x]="pieSize / 2 + cos(slice.mid) * 0.68 * pieSize / 2" [attr.y]="pieSize / 2 + sin(slice.mid) * 0.68 * pieSize / 2" text-anchor="middle" dominant-baseline="middle" [attr.fill]="inkOf(slice.label, i)" [class.dim]="dim(slice.key)" [class.recede]="receded(slice.label)">{{ slice.share }}%</text>
              }
            }
          }
        </svg>
        <ul class="legend">
          @for (slice of slices(); track slice.label; let i = $index) {
            <li [class.hit]="hit(slice.key)" [class.dim]="dim(slice.key)" [class.recede]="receded(slice.label)" (click)="choose(slice, $event)">
              <span class="dot" [style.background]="sliceColour(slice.label, i)"></span>
              <span class="name">{{ sliceName(slice.label) }}</span>
              <span class="num">{{ format(slice.value) }}</span>
              <span class="share">{{ slice.share }}%</span>
            </li>
          }
        </ul>
      </div>
    } @else {
      @switch (visual()) {
        @case ('stacked') {
          @if (timeline()) {
            <!-- Days as a timeline, each day's parts stacked in their colours, its total over them; a long stretch scrolls sideways. -->
            @if (stackDays(); as d) {
              <div class="timeline">
                <svg class="day-axis" [attr.width]="left" [attr.height]="height" aria-hidden="true">
                  @for (tick of d.ticks; track $index) {
                    <text class="axis" [attr.x]="left - 6" [attr.y]="tick.y + 4" text-anchor="end">{{ tick.label }}</text>
                  }
                </svg>
                <div class="day-scroll">
                  <svg [attr.width]="d.width" [attr.height]="height" role="img" [attr.aria-label]="label()">
                    @for (tick of d.ticks; track $index) {
                      <line class="grid" x1="0" [attr.x2]="d.width" [attr.y1]="tick.y" [attr.y2]="tick.y" />
                    }
                    @for (column of d.columns; track column.label; let i = $index) {
                      @if (!column.empty && column.total > 0) {
                        <g class="pick" [class.hit]="hit(column.key)" [class.dim]="dim(column.key)" (click)="choose(column, $event)" (mousemove)="showStackTip($event, column)" (mouseleave)="hideTip()">
                          <clipPath [attr.id]="uid + '-day-' + i"><path [attr.d]="topRound(column.x, column.top, column.w, column.foot - column.top)" /></clipPath>
                          <g class="grow-y mark" [style.--i]="i">
                            <g [attr.clip-path]="'url(#' + uid + '-day-' + i + ')'">
                              @for (part of column.parts; track part.series) {
                                @if (part.h > 0) {
                                  <rect [attr.x]="column.x" [attr.y]="part.y" [attr.width]="column.w" [attr.height]="part.h" [attr.fill]="seriesColour(part.name, part.series)" />
                                }
                              }
                            </g>
                          </g>
                          @if (d.values) {
                            <text class="value after" [style.--i]="i" [attr.x]="column.mid" [attr.y]="column.top - 5" text-anchor="middle">{{ column.text }}</text>
                          }
                        </g>
                      }
                      <text class="axis" [attr.x]="fit() && i === 0 ? column.x : column.mid" [attr.y]="height - 8" [attr.text-anchor]="fit() && i === 0 ? 'start' : 'middle'">{{ column.name }}</text>
                    }
                  </svg>
                </div>
              </div>
              <ul class="series-legend">
                @for (name of d.names; track $index; let i = $index) {
                  <li><span class="dot" [style.background]="seriesColour(name, i)"></span>{{ name }}</li>
                }
              </ul>
            } @else { <p class="none">Nothing to stack yet.</p> }
          } @else if (stack(); as s) {
            <!-- Modern stacks: each cause parted from the next by a thin gap, a soft gloss across the column, a faint dashed grid; the
                 total over each stack, each cause's amount in the tip. -->
            <svg [attr.width]="width()" [attr.height]="height" role="img" [attr.aria-label]="label()">
              <defs>
                <linearGradient [attr.id]="uid + '-gloss'" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0" stop-color="#fff" stop-opacity="0.22" />
                  <stop offset="0.6" stop-color="#fff" stop-opacity="0.04" />
                  <stop offset="1" stop-color="#000" stop-opacity="0.05" />
                </linearGradient>
              </defs>
              @for (tick of s.ticks; track $index) {
                <line class="grid" [class.dash]="!$first" [attr.x1]="left" [attr.x2]="width() - 8" [attr.y1]="tick.y" [attr.y2]="tick.y" />
                <text class="axis" [attr.x]="left - 6" [attr.y]="tick.y + 4" text-anchor="end">{{ tick.label }}</text>
              }
              @for (column of s.columns; track column.label; let ci = $index) {
                <g class="pick" [class.hit]="hit(column.key)" [class.dim]="dim(column.key)" (click)="choose(column, $event)" (mousemove)="showStackTip($event, column)" (mouseleave)="hideTip()">
                <path class="slot" [attr.d]="slot(column.x, column.w)" />
                <!-- The stack cut to a column's outline, so its top is rounded as every column's is, however thin its top part. -->
                <clipPath [attr.id]="uid + '-stack-' + ci"><path [attr.d]="topRound(column.x, column.top, column.w, column.foot - column.top)" /></clipPath>
                <g class="grow-y mark" [style.--i]="ci">
                  <g [attr.clip-path]="'url(#' + uid + '-stack-' + ci + ')'">
                    @for (part of column.parts; track part.series) {
                      @if (part.h > 0) {
                        <rect [attr.x]="column.x" [attr.y]="part.y" [attr.width]="column.w" [attr.height]="part.h" [attr.fill]="seriesColour(part.name, part.series)" />
                      }
                    }
                    <rect class="gloss" [attr.x]="column.x" [attr.y]="column.top" [attr.width]="column.w" [attr.height]="column.foot - column.top" [attr.fill]="'url(#' + uid + '-gloss)'" />
                    <!-- A thin gap under each part that has another under it (not under a sliver, which the gap would hide). -->
                    @for (part of column.parts; track part.series) {
                      @if (part.h >= 3 && part.y + part.h < column.foot - 0.5) {
                        <line class="part-gap" [attr.x1]="column.x" [attr.x2]="column.x + column.w" [attr.y1]="part.y + part.h" [attr.y2]="part.y + part.h" />
                      }
                    }
                  </g>
                </g>
                <!-- Each part's amount, written in it when its column is wide enough to hold it (else in the tip). -->
                @for (part of column.parts; track part.series) {
                  @if (part.text) {
                    <text class="segment after" [style.--i]="ci" [attr.x]="column.x + column.w / 2" [attr.y]="part.y + part.h / 2" text-anchor="middle" dominant-baseline="middle">{{ part.text }}</text>
                  }
                }
                @if (column.text) {
                  <text class="value after" [style.--i]="ci" [attr.x]="column.x + column.w / 2" [attr.y]="column.top - 5" text-anchor="middle">{{ column.text }}</text>
                }
                <text class="axis" [attr.x]="column.x + column.w / 2" [attr.y]="height - 8" text-anchor="middle">{{ column.short }}</text>
                </g>
              }
              @if (totalLine() && s.columns.length) {
                <polyline class="total-line draw-line" [style.--len]="lengthOf(s.line)" [attr.points]="s.line" fill="none" [attr.stroke]="totalColour" stroke-width="2" stroke-dasharray="7 5" stroke-linecap="round" stroke-linejoin="round" />
                @for (column of s.columns; track column.label) {
                  <circle class="total-line late" [attr.cx]="column.x + column.w / 2" [attr.cy]="column.top" r="4" fill="#fff" [attr.stroke]="totalColour" stroke-width="2" />
                }
              }
            </svg>
            <ul class="series-legend">
              @for (name of s.names; track $index; let i = $index) {
                <li><span class="dot" [style.background]="seriesColour(name, i)"></span>{{ name }}</li>
              }
              @if (totalLine()) {
                <li><span class="dash" [style.borderColor]="totalColour"></span>Total</li>
              }
            </ul>
          } @else { <p class="none">Nothing to stack yet.</p> }
        }
        @case ('lollipop') {
          @if (comparison(); as c) {
            <svg [attr.width]="width()" [attr.height]="c.height" role="img" [attr.aria-label]="label() || 'Lollipop chart'">
              <line class="zero" [attr.x1]="c.zero" [attr.x2]="c.zero" y1="0" [attr.y2]="c.height - 28" />
              @for (point of c.rows; track $index; let i = $index) {
                <g [attr.transform]="'translate(0,' + (i * 28 + 4) + ')'" [class.hit]="hit(point.key)" [class.dim]="dim(point.key)" (click)="choose(point, $event)" (mousemove)="showTip($event, point.label, [{ value: format(point.value) }])" (mouseleave)="hideTip()">
                  <text class="axis" x="0" y="16">{{ point.short }}</text>
                  <line class="fade-in" [style.--i]="i" [attr.x1]="c.zero" [attr.x2]="point.x" y1="12" y2="12" [attr.stroke]="colour(0)" stroke-width="2.5" />
                  <circle class="comparison-point pop-in" [style.--i]="i" [attr.cx]="point.x" cy="12" r="5" [attr.fill]="colour(0)" />
                  <text class="value after" [style.--i]="i" [attr.x]="width() - 4" y="16" text-anchor="end">{{ format(point.value) }}</text>
                </g>
              }
              @for (tick of c.ticks; track $index) {
                <text class="axis" [attr.x]="tick.x" [attr.y]="c.height - 6" text-anchor="middle">{{ tick.label }}</text>
              }
            </svg>
            @if (c.omitted) { <p class="chart-note">Showing the {{ c.rows.length }} largest of {{ c.rows.length + c.omitted }} groups.</p> }
          } @else { <p class="none">No finite values to chart.</p> }
        }
        @case ('dot') {
          @if (comparison(); as c) {
            <svg [attr.width]="width()" [attr.height]="c.height" role="img" [attr.aria-label]="label() || 'Dot plot'">
              <line class="zero" [attr.x1]="c.zero" [attr.x2]="c.zero" y1="0" [attr.y2]="c.height - 28" />
              @for (point of c.rows; track $index; let i = $index) {
                <g [attr.transform]="'translate(0,' + (i * 28 + 4) + ')'" [class.hit]="hit(point.key)" [class.dim]="dim(point.key)" (click)="choose(point, $event)" (mousemove)="showTip($event, point.label, [{ value: format(point.value) }])" (mouseleave)="hideTip()">
                  <text class="axis" x="0" y="16">{{ point.short }}</text>
                  <line class="grid" [attr.x1]="c.left" [attr.x2]="c.right" y1="12" y2="12" />
                  <circle class="comparison-point pop-in" [style.--i]="i" [attr.cx]="point.x" cy="12" r="5" [attr.fill]="colour(0)" />
                  <text class="value after" [style.--i]="i" [attr.x]="width() - 4" y="16" text-anchor="end">{{ format(point.value) }}</text>
                </g>
              }
              @for (tick of c.ticks; track $index) {
                <text class="axis" [attr.x]="tick.x" [attr.y]="c.height - 6" text-anchor="middle">{{ tick.label }}</text>
              }
            </svg>
            @if (c.omitted) { <p class="chart-note">Showing the {{ c.rows.length }} largest of {{ c.rows.length + c.omitted }} groups.</p> }
          } @else { <p class="none">No finite values to chart.</p> }
        }
        @case ('pareto') {
          @if (pareto(); as p) {
            <svg [attr.width]="width()" [attr.height]="height" role="img" [attr.aria-label]="label() || 'Pareto chart'">
              @for (tick of p.ticks; track $index) {
                <line class="grid" [attr.x1]="left" [attr.x2]="width() - 44" [attr.y1]="tick.y" [attr.y2]="tick.y" />
                <text class="axis" [attr.x]="left - 6" [attr.y]="tick.y + 4" text-anchor="end">{{ tick.label }}</text>
                <text class="axis" [attr.x]="width() - 38" [attr.y]="tick.y + 4">{{ tick.percent }}%</text>
              }
              @for (point of p.rows; track $index; let i = $index) {
                <path class="pareto-bar grow-y mark pick" [style.--i]="i" [class.hit]="hit(point.key)" [class.dim]="dim(point.key)" (click)="choose(point, $event)" (mousemove)="showTip($event, point.label, [{ value: format(point.value) }, { name: 'Cumulative', value: point.percent + '%' }])" (mouseleave)="hideTip()" [attr.d]="topRound(point.x, point.y, point.w, point.h)" [attr.fill]="colour(0)" />
                <text class="axis" [attr.x]="point.cx" [attr.y]="height - 8" text-anchor="middle">{{ point.short }}</text>
              }
              <polyline class="cumulative-line draw-line" [style.--len]="lengthOf(p.path)" [attr.points]="p.path" fill="none" [attr.stroke]="colour(2)" stroke-width="2.5" stroke-linejoin="round" />
              @for (point of p.rows; track $index; let i = $index) {
                <circle class="cumulative-point pop-in late-pop dotmark" [style.--i]="i" [attr.cx]="point.cx" [attr.cy]="point.cy" r="3.5" [attr.fill]="colour(2)" (mousemove)="showTip($event, point.label, [{ name: 'Cumulative', value: point.percent + '%' }])" (mouseleave)="hideTip()" />
              }
            </svg>
            <p class="chart-note">Bars: value · Line: cumulative share@if (p.combined) { · Remaining groups combined as Other }</p>
          } @else { <p class="none">Pareto needs non-negative values with a positive total.</p> }
        }
        @case ('polar') {
          @if (polar(); as p) {
            <div class="round">
              <svg [attr.width]="pieSize" [attr.height]="pieSize" viewBox="-1.05 -1.05 2.1 2.1" role="img" [attr.aria-label]="label() || 'Polar area chart'">
                <g class="spin-in">
                  @for (sector of p.sectors; track $index; let i = $index) {
                    <path class="polar-sector mark pick" [class.hit]="hit(sector.key)" [class.dim]="dim(sector.key)" (click)="choose(sector, $event)" (mousemove)="showTip($event, sector.label, [{ value: format(sector.value) + ' · ' + sector.percent + '%' }])" (mouseleave)="hideTip()" [attr.d]="sector.path" [attr.fill]="colour(i)" stroke="#fff" stroke-width="0.015" />
                  }
                </g>
              </svg>
              <ul class="legend">
                @for (sector of p.sectors; track $index; let i = $index) {
                  <li [class.hit]="hit(sector.key)" [class.dim]="dim(sector.key)" (click)="choose(sector, $event)"><span class="dot" [style.background]="colour(i)"></span><span class="name" [title]="sector.label">{{ sector.label }}</span><span class="num">{{ format(sector.value) }} · {{ sector.percent }}%</span></li>
                }
              </ul>
            </div>
            <p class="chart-note">Each sector has the same angle; its area represents the value.@if (p.combined) { Remaining groups combined as Other. }</p>
          } @else { <p class="none">Polar area needs non-negative values with a positive total.</p> }
        }
        @case ('bar') {
          @if (barChart(); as b) {
            <svg class="bar-soft" [attr.width]="width()" [attr.height]="b.height" role="img" [attr.aria-label]="label()">
              <!-- The scale under the bars, a line up from each tick, so a bar can be read against it as well as by its number. -->
              @for (tick of b.ticks; track $index) {
                <line class="grid" [attr.x1]="tick.x" [attr.x2]="tick.x" y1="0" [attr.y2]="b.plot" />
                <text class="axis" [attr.x]="tick.x" [attr.y]="b.plot + 16" text-anchor="middle">{{ tick.label }}</text>
              }
              @for (bar of b.rows; track bar.label; let i = $index) {
                <g class="pick" [attr.transform]="'translate(0,' + (i * b.row) + ')'" [class.hit]="hit(bar.key)" [class.dim]="dim(bar.key)" (click)="bar.others || choose(bar, $event)" (mousemove)="showTip($event, bar.label, [{ value: format(bar.value) }, { name: 'Share', value: bar.share + '%' }])" (mouseleave)="hideTip()">
                  <!-- The whole row answers the pointer, so a short bar is as easy to hover as a long one. -->
                  <rect class="slot" x="0" y="0" [attr.width]="width()" [attr.height]="b.row" />
                  <text class="axis name" [attr.x]="b.left - 10" [attr.y]="b.row / 2 + 4" text-anchor="end">{{ bar.name }}</text>
                  <path class="grow-x mark" [style.--i]="i" [attr.d]="rightRound(b.left, (b.row - b.thick) / 2, bar.size, b.thick)" [attr.fill]="bar.others ? 'rgba(60, 60, 67, 0.28)' : zoneColours() ? zoneColour(bar.label) : colour(i)" />
                  <text class="value after" [style.--i]="i" [attr.x]="b.left + bar.size + 8" [attr.y]="b.row / 2 + 4">{{ format(bar.value) }}<tspan class="share" dx="6">{{ bar.share }}%</tspan></text>
                </g>
              }
              <line class="zero" [attr.x1]="b.left" [attr.x2]="b.left" y1="0" [attr.y2]="b.plot" />
            </svg>
          }
        }
        @case ('funnel') {
          <svg [attr.width]="width()" [attr.height]="stages().length * 30 + 8" role="img" [attr.aria-label]="label()">
            @for (stage of stages(); track stage.label; let i = $index) {
              <g class="pick" [attr.transform]="'translate(0,' + (i * 30 + 4) + ')'" [class.hit]="hit(stage.key)" [class.dim]="dim(stage.key)" (click)="choose(stage, $event)" (mousemove)="showTip($event, stage.label, [{ value: format(stage.value) }, { name: 'Of the first', value: stage.pct + '%' }])" (mouseleave)="hideTip()">
                <text class="axis" x="0" y="17">{{ stage.short }}</text>
                <rect class="grow-x middle mark" [style.--i]="i" [attr.x]="stage.x" y="2" [attr.width]="stage.size" height="24" rx="2" [attr.fill]="colour(i)" />
                <text class="value after" [style.--i]="i" [attr.x]="labelWidth + (width() - labelWidth - 60) + 8" y="18">{{ format(stage.value) }}</text>
              </g>
            }
          </svg>
        }
        @case ('treemap') {
          <svg [attr.width]="width()" [attr.height]="height" role="img" [attr.aria-label]="label()">
            @for (tile of tiles(); track tile.label; let i = $index) {
              <rect class="pop-in mark pick" [style.--i]="i" [class.hit]="hit(tile.key)" [class.dim]="dim(tile.key)" (click)="choose(tile, $event)" (mousemove)="showTip($event, tile.label, [{ value: format(tile.value) }])" (mouseleave)="hideTip()" [attr.x]="tile.x + 1" [attr.y]="tile.y + 1" [attr.width]="tile.w - 2" [attr.height]="tile.h - 2" rx="3" [attr.fill]="colour(i)" />
              @if (tile.w > 56 && tile.h > 34) {
                <text class="tile-label after" [style.--i]="i" [attr.x]="tile.x + 8" [attr.y]="tile.y + 18">{{ short(tile.label, tile.w / 7) }}</text>
                <text class="tile-value after" [style.--i]="i" [attr.x]="tile.x + 8" [attr.y]="tile.y + 33">{{ format(tile.value) }}</text>
              }
            }
          </svg>
        }
        @case ('radar') {
          @if (radar(); as r) {
            <svg [attr.width]="width()" [attr.height]="height" role="img" [attr.aria-label]="label()">
              @for (ring of r.rings; track $index) {
                <polygon [attr.points]="ring" fill="none" stroke="rgba(60,60,67,0.12)" />
              }
              @for (spoke of r.spokes; track spoke.label) {
                <line [attr.x1]="r.cx" [attr.y1]="r.cy" [attr.x2]="spoke.x2" [attr.y2]="spoke.y2" stroke="rgba(60,60,67,0.12)" />
                <text class="axis" [attr.x]="spoke.lx" [attr.y]="spoke.ly" [attr.text-anchor]="spoke.anchor">{{ spoke.short }}</text>
              }
              <polygon class="grow-out" [style.transform-origin]="r.cx + 'px ' + r.cy + 'px'" [attr.points]="r.shape" [attr.fill]="colour(0)" fill-opacity="0.25" [attr.stroke]="colour(0)" stroke-width="2.5" stroke-linejoin="round" />
              @for (spoke of r.spokes; track spoke.label) {
                <circle class="pop-in late-pop dotmark" [attr.cx]="spoke.vx" [attr.cy]="spoke.vy" r="3.5" [attr.fill]="colour(0)" [class.dim]="dim(spoke.key)" (mousemove)="showTip($event, spoke.label, [{ value: format(spoke.value) }])" (mouseleave)="hideTip()" />
                @if (pickable()) {
                <circle class="target" [class.hit]="hit(spoke.key)" [class.dim]="dim(spoke.key)" (click)="choose(spoke, $event)" (mousemove)="showTip($event, spoke.label, [{ value: format(spoke.value) }])" (mouseleave)="hideTip()" [attr.cx]="spoke.vx" [attr.cy]="spoke.vy" r="12" />
              }
              }
            </svg>
          } @else {
            <p class="none">A radar needs at least 3 groups.</p>
          }
        }
        @case ('waterfall') {
          <svg [attr.width]="width()" [attr.height]="height" role="img" [attr.aria-label]="label()">
            @for (tick of wfTicks(); track $index) {
              <line class="grid" [attr.x1]="left" [attr.x2]="width() - 8" [attr.y1]="tick.y" [attr.y2]="tick.y" />
              <text class="axis" [attr.x]="left - 6" [attr.y]="tick.y + 4" text-anchor="end">{{ tick.label }}</text>
            }
            @for (step of steps(); track step.label; let i = $index) {
              <path class="grow-y mark pick" [class.from-top]="!step.total && step.value < 0" [style.--i]="i" [class.hit]="hit(step.key)" [class.dim]="dim(step.key)" (click)="choose(step, $event)" (mousemove)="showTip($event, step.label, [{ value: (step.total ? '' : step.value >= 0 ? '+' : '') + format(step.value) }])" (mouseleave)="hideTip()" [attr.d]="!step.total && step.value < 0 ? bottomRound(step.x, step.y, step.w, step.h) : topRound(step.x, step.y, step.w, step.h)" [attr.fill]="step.colour" />
              @if (step.w > 22) {
                <text class="value after" [style.--i]="i" [attr.x]="step.x + step.w / 2" [attr.y]="step.y - 5" text-anchor="middle">{{ format(step.value) }}</text>
              }
              <text class="axis" [attr.x]="step.x + step.w / 2" [attr.y]="height - 8" text-anchor="middle">{{ step.short }}</text>
            }
          </svg>
        }
        @case ('area') {
          <svg [attr.width]="width()" [attr.height]="height" role="img" [attr.aria-label]="label()">
            @for (tick of ticks(); track $index) {
              <line class="grid" [attr.x1]="left" [attr.x2]="width() - 8" [attr.y1]="tick.y" [attr.y2]="tick.y" />
              <text class="axis" [attr.x]="left - 6" [attr.y]="tick.y + 4" text-anchor="end">{{ tick.label }}</text>
            }
            <defs>
              <linearGradient id="area-wash" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" [attr.stop-color]="colour(0)" stop-opacity="0.32" />
                <stop offset="100%" [attr.stop-color]="colour(0)" stop-opacity="0.02" />
              </linearGradient>
            </defs>
            <polygon class="area-in" [attr.points]="areaPath()" fill="url(#area-wash)" />
            <polyline class="draw-line" [style.--len]="lengthOf(linePath())" [attr.points]="linePath()" fill="none" [attr.stroke]="colour(0)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
            @for (dot of dots(); track $index; let i = $index) {
              <circle class="pop-in late-pop dotmark ring" [class.quiet]="dots().length > 24" [style.--i]="i" [attr.cx]="dot.x" [attr.cy]="dot.y" r="3.5" [attr.stroke]="colour(0)" [class.dim]="dim(dot.key)" (mousemove)="showTip($event, dot.label, [{ value: format(dot.value) }])" (mouseleave)="hideTip()" />
              @if (pickable()) {
                <circle class="target" [class.hit]="hit(dot.key)" [class.dim]="dim(dot.key)" (click)="choose(dot, $event)" (mousemove)="showTip($event, dot.label, [{ value: format(dot.value) }])" (mouseleave)="hideTip()" [attr.cx]="dot.x" [attr.cy]="dot.y" r="12" />
              }
              @if (dot.showLabel) {
                <text class="axis" [attr.x]="dot.x" [attr.y]="height - 8" text-anchor="middle">{{ dot.short }}</text>
              }
            }
          </svg>
        }
        @case ('line') {
          <svg [attr.width]="width()" [attr.height]="height" role="img" [attr.aria-label]="label()">
            @for (tick of ticks(); track $index) {
              <line class="grid" [attr.x1]="left" [attr.x2]="width() - 8" [attr.y1]="tick.y" [attr.y2]="tick.y" />
              <text class="axis" [attr.x]="left - 6" [attr.y]="tick.y + 4" text-anchor="end">{{ tick.label }}</text>
            }
            <defs>
              <linearGradient id="line-wash" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" [attr.stop-color]="colour(0)" stop-opacity="0.2" />
                <stop offset="100%" [attr.stop-color]="colour(0)" stop-opacity="0" />
              </linearGradient>
            </defs>
            <polygon class="area-in" [attr.points]="areaPath()" fill="url(#line-wash)" />
            <polyline class="draw-line" [style.--len]="lengthOf(linePath())" [attr.points]="linePath()" fill="none" [attr.stroke]="colour(0)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
            @for (dot of dots(); track $index; let i = $index) {
              <circle class="pop-in late-pop dotmark ring" [class.quiet]="dots().length > 24" [style.--i]="i" [attr.cx]="dot.x" [attr.cy]="dot.y" r="3.5" [attr.stroke]="colour(0)" [class.dim]="dim(dot.key)" (mousemove)="showTip($event, dot.label, [{ value: format(dot.value) }])" (mouseleave)="hideTip()" />
              @if (pickable()) {
                <circle class="target" [class.hit]="hit(dot.key)" [class.dim]="dim(dot.key)" (click)="choose(dot, $event)" (mousemove)="showTip($event, dot.label, [{ value: format(dot.value) }])" (mouseleave)="hideTip()" [attr.cx]="dot.x" [attr.cy]="dot.y" r="12" />
              }
              @if (dot.showLabel) {
                <text class="axis" [attr.x]="dot.x" [attr.y]="height - 8" text-anchor="middle">{{ dot.short }}</text>
              }
            }
          </svg>
        }
        @default {
          @if (timeline()) {
            <div class="timeline">
              <svg class="day-axis" [attr.width]="left" [attr.height]="height" aria-hidden="true">
                @for (tick of days().ticks; track $index) {
                  <text class="axis" [attr.x]="left - 6" [attr.y]="tick.y + 4" text-anchor="end">{{ tick.label }}</text>
                }
              </svg>
              <div class="day-scroll">
                <svg [attr.width]="days().width" [attr.height]="height" role="img" [attr.aria-label]="label()">
                  @for (tick of days().ticks; track $index) {
                    <line class="grid" x1="0" [attr.x2]="days().width" [attr.y1]="tick.y" [attr.y2]="tick.y" />
                  }
                  @for (column of days().columns; track column.label; let i = $index) {
                    @if (!column.empty) {
                      <path class="grow-y mark pick" [style.--i]="i" [attr.d]="topRound(column.x, column.y, column.w, column.h)" [attr.fill]="colour(0)" [class.hit]="hit(column.key)" [class.dim]="dim(column.key)" (click)="choose(column, $event)" (mousemove)="showTip($event, column.label, [{ value: format(column.value) }])" (mouseleave)="hideTip()" />
                      @if (days().values) {
                        <text class="value after" [style.--i]="i" [attr.x]="column.mid" [attr.y]="column.y - 5" text-anchor="middle">{{ column.text }}</text>
                      }
                    }
                    <text class="axis" [attr.x]="fit() && i === 0 ? column.x : column.mid" [attr.y]="height - 8" [attr.text-anchor]="fit() && i === 0 ? 'start' : 'middle'">{{ column.name }}</text>
                  }
                </svg>
              </div>
            </div>
          } @else {
            <!-- Modern columns: a soft light down each column, its amount in its top (over it when it is too short), a faint dashed grid,
                 a dashed Average line, and the biggest group in full colour, the others a touch lighter. -->
            <svg [attr.width]="width()" [attr.height]="height" role="img" [attr.aria-label]="label()">
              <defs>
                <linearGradient [attr.id]="uid + '-sheen'" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stop-color="#fff" stop-opacity="0.32" />
                  <stop offset="0.55" stop-color="#fff" stop-opacity="0.06" />
                  <stop offset="1" stop-color="#fff" stop-opacity="0" />
                </linearGradient>
              </defs>
              @for (tick of ticks(); track $index) {
                <line class="grid" [class.dash]="!$first" [attr.x1]="left" [attr.x2]="width() - 8" [attr.y1]="tick.y" [attr.y2]="tick.y" />
                <text class="axis" [attr.x]="left - 6" [attr.y]="tick.y + 4" text-anchor="end">{{ tick.label }}</text>
              }
              @for (column of columns(); track column.label; let i = $index) {
                <g class="pick" (mousemove)="showTip($event, column.label, [{ value: format(column.value) }])" (mouseleave)="hideTip()">
                  <!-- The whole slot answers the pointer, so a short bar (or its name) is as easy to hover as a tall one. -->
                  <path class="slot" [attr.d]="slot(column.x, column.w)" />
                  <path class="grow-y mark" [class.soft]="!column.peak" [style.--i]="i" [attr.d]="topRound(column.x, column.y, column.w, column.h)" [attr.fill]="zoneColour(column.label)" [class.hit]="hit(column.key)" [class.dim]="dim(column.key)" (click)="choose(column, $event)" />
                  <path class="grow-y sheen" [style.--i]="i" [attr.d]="topRound(column.x, column.y, column.w, column.h)" [attr.fill]="'url(#' + uid + '-sheen)'" />
                  <text class="axis" [attr.x]="column.x + column.w / 2" [attr.y]="height - 8" text-anchor="middle">{{ column.short }}</text>
                </g>
              }
              <!-- The Average over the columns, and the amounts over it, so the line never crosses out a number. -->
              @if (average(); as avg) {
                <g class="avg after" [style.--i]="columns().length">
                  <line class="avg-line" [attr.x1]="left" [attr.x2]="width() - 8" [attr.y1]="avg.y" [attr.y2]="avg.y" />
                  <text class="avg-text" [attr.x]="width() - 10" [attr.y]="avg.y - 5" text-anchor="end">Avg {{ avg.text }}</text>
                </g>
              }
              @for (column of columns(); track column.label; let i = $index) {
                @if (column.text) {
                  @if (column.inside) {
                    <text class="value in after" [style.--i]="i" [style.fill]="column.ink" [attr.x]="column.x + column.w / 2" [attr.y]="column.y + 15" text-anchor="middle">{{ column.text }}</text>
                  } @else {
                    <text class="value over after" [style.--i]="i" [attr.x]="column.x + column.w / 2" [attr.y]="column.y - 5" text-anchor="middle">{{ column.text }}</text>
                  }
                }
              }
            </svg>
          }
        }
      }
    }
    @if (tip(); as t) {
      <div class="tip" role="tooltip" [style.left.px]="t.x" [style.top.px]="t.y">
        <strong>{{ t.title }}</strong>
        @for (line of t.lines; track $index) {
          <span class="tip-line">
            @if (line.colour) { <i class="tip-dot" [style.background]="line.colour"></i> }
            @if (line.name) { <span class="tip-name">{{ line.name }}</span> }
            <span class="tip-value">{{ line.value }}</span>
          </span>
        }
      </div>
    }
  `,
  styles: `
    :host { display: block; min-width: 0; position: relative; }
    .slot { fill: transparent; pointer-events: all; }
    /* The slot under the pointer is faintly shaded, as the best dashboards guide the eye to the column read. */
    .pick:hover > .slot { fill: rgba(60, 60, 67, 0.05); }
    @media (prefers-reduced-motion: no-preference) { .slot { transition: fill var(--dur-fast) var(--ease); } }
    /* The full name of the column the pointer is on (the axis cuts a long one short). */
    .tip { position: absolute; z-index: 5; transform: translate(-50%, calc(-100% - 12px)); pointer-events: none; display: flex; flex-direction: column; gap: 4px; min-width: 120px; padding: 9px 12px; border-radius: 12px; background: rgb(29 29 31 / 0.9); -webkit-backdrop-filter: saturate(180%) blur(14px); backdrop-filter: saturate(180%) blur(14px); color: #fff; font-size: 12px; line-height: 1.35; white-space: nowrap; letter-spacing: -0.005em; box-shadow: 0 0 0 0.5px rgb(255 255 255 / 0.1) inset, 0 10px 28px -6px rgb(0 0 0 / 0.38), 0 2px 6px rgb(0 0 0 / 0.16); }
    .tip strong { font-weight: 600; font-size: 12.5px; padding-bottom: 2px; margin-bottom: 1px; border-bottom: 0.5px solid rgb(255 255 255 / 0.16); }
    .tip-line { display: flex; align-items: center; gap: 6px; }
    .tip-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
    .tip-name { opacity: 0.8; }
    .tip-value { margin-left: auto; font-weight: 600; font-variant-numeric: tabular-nums; padding-left: 10px; }
    /* A chart draws itself, as the web's do ("add animation also"): bars grow, lines draw, slices sweep round,
       one group a little after another (at most about half a second in all); its numbers come once the marks are up.
       Fill backwards only, so once it is done the dimming of a cross-filter is the chart's own again. */
    @media (prefers-reduced-motion: no-preference) {
      .grow-y, .grow-x, .pop-in, .fade-in { animation-duration: 700ms; animation-timing-function: cubic-bezier(0.22, 1, 0.36, 1); animation-fill-mode: backwards; animation-delay: calc(min(var(--i, 0), 14) * 35ms); }
      .grow-y { transform-box: fill-box; transform-origin: 50% 100%; animation-name: chart-grow-y; }
      .grow-y.from-top { transform-origin: 50% 0; }
      .grow-x { transform-box: fill-box; transform-origin: 0 50%; animation-name: chart-grow-x; }
      .grow-x.middle { transform-origin: 50% 50%; }
      .pop-in { transform-box: fill-box; transform-origin: 50% 50%; animation-name: chart-pop; animation-duration: 420ms; }
      .pop-in.late-pop { animation-delay: calc(min(var(--i, 0), 14) * 35ms + 450ms); }
      .fade-in { animation-name: chart-fade; }
      .after { animation: chart-fade 320ms ease-out backwards; animation-delay: calc(min(var(--i, 0), 14) * 35ms + 420ms); }
      .late { animation: chart-fade 360ms ease-out 520ms backwards; }
      .spin-in { transform-origin: 0 0; animation: chart-spin 700ms cubic-bezier(0.22, 1, 0.36, 1) backwards; }
      .rise-in { transform-origin: 0 0; animation: chart-rise 700ms cubic-bezier(0.22, 1, 0.36, 1) backwards; }
      .grow-out { animation: chart-grow-out 700ms cubic-bezier(0.22, 1, 0.36, 1) backwards; }
      .area-in { animation: chart-fade 700ms ease-out 200ms backwards; }
      .draw-line { stroke-dasharray: calc(var(--len, 0) * 1px) calc(var(--len, 0) * 1px); animation: chart-draw-line 900ms cubic-bezier(0.33, 1, 0.68, 1) backwards; }
      .draw { stroke-dasharray: 1 1; animation: chart-draw 900ms cubic-bezier(0.33, 1, 0.68, 1) backwards; }
      .tip { animation: chart-tip 140ms ease-out; }
    }
    @keyframes chart-grow-y { from { transform: scaleY(0); } }
    @keyframes chart-grow-x { from { transform: scaleX(0); } }
    @keyframes chart-pop { from { opacity: 0; transform: scale(0.3); } }
    @keyframes chart-fade { from { opacity: 0; } }
    @keyframes chart-rise { from { opacity: 0; transform: translateY(0.25px) scale(0.7); } }
    @keyframes chart-spin { from { opacity: 0; transform: rotate(-80deg) scale(0.55); } }
    @keyframes chart-grow-out { from { opacity: 0; transform: scale(0); } }
    @keyframes chart-draw-line { from { stroke-dashoffset: calc(var(--len, 0) * 1px); } to { stroke-dashoffset: 0; } }
    @keyframes chart-draw { from { stroke-dashoffset: 1; } to { stroke-dashoffset: 0; } }
    @keyframes chart-tip { from { opacity: 0; transform: translate(-50%, calc(-100% - 6px)); } }
    svg { display: block; overflow: visible; }
    .total-line { pointer-events: none; }
    .hit { cursor: pointer; }
    .dim { opacity: 0.3; }
    /* A chart answers the pointer, as Power BI's do: the mark under it lifts (a touch brighter, a soft shadow; a slice also
       moves out from the middle) and the others step back; a click's dimming fades in and out instead of snapping. */
    svg:has(.pick:hover) .pick:not(:hover):not(.dim) .mark:not(.dim),
    svg:has(.pick:hover) .mark.pick:not(:hover):not(.dim) { opacity: 0.5; }
    .pick:hover .mark,
    .mark.pick:hover { filter: brightness(1.06) drop-shadow(0 2px 5px rgb(0 0 0 / 0.22)); }
    /* A slice is drawn in the unit circle, which is scaled up to the pie, so its shadow is measured in that circle. */
    .mark.pick.slice:hover,
    .mark.pick.polar-sector:hover { filter: brightness(1.06) drop-shadow(0 0.015px 0.04px rgb(0 0 0 / 0.3)); }
    .pick.dim:hover,
    .pick:hover .mark.dim,
    .legend li.dim:hover { opacity: 0.6; }
    .recede:not(.dim) { opacity: 0.5; }
    @media (prefers-reduced-motion: no-preference) {
      svg :is(rect, path, circle, g, text, polyline) { transition: opacity var(--dur) var(--ease); }
      .legend li { transition: opacity var(--dur) var(--ease); }
      .mark { transition: opacity var(--dur) var(--ease), filter var(--dur) var(--ease); }
      .slice { transition: opacity var(--dur) var(--ease), filter var(--dur) var(--ease), transform var(--dur-spring) var(--ease-spring); }
      .slice:hover, .slice.lit { transform: translate(calc(var(--dx, 0) * 1px), calc(var(--dy, 0) * 1px)); }
      .dotmark { transition: opacity var(--dur) var(--ease), transform var(--dur) var(--ease-spring); }
      .dotmark:hover, .dotmark:has(+ .target:hover) { transform: scale(1.7); }
    }
    .target { fill: transparent; pointer-events: none; }
    .target.hit { pointer-events: all; }
    .bar-soft .grid { stroke: rgba(60, 60, 67, 0.05); stroke-dasharray: 2 5; }
    .grid { stroke: rgba(60, 60, 67, 0.09); stroke-width: 1; shape-rendering: crispEdges; }
    /* The modern columns and stacks: the grid faint and dashed over a solid baseline. */
    .grid.dash { stroke: rgba(60, 60, 67, 0.12); stroke-dasharray: 3 4; }
    /* A column's soft light, laid over it; the pointer goes through it to the column. */
    .sheen { pointer-events: none; }
    /* The biggest group in full colour, the others a touch lighter (all full again under the pointer). */
    .mark.soft { fill-opacity: 0.8; }
    .pick:hover .mark.soft { fill-opacity: 1; }
    /* An amount in the top of its column: in the column's ink, with no white halo. */
    .value.in { stroke: none; font-weight: 700; pointer-events: none; }
    .value.over { pointer-events: none; }
    /* The Average: a dashed line across, its amount at its right end. */
    .avg-line { stroke: #6e6e73; stroke-opacity: 0.55; stroke-width: 1.25; stroke-dasharray: 5 4; pointer-events: none; }
    .avg-text { font-size: 10.5px; font-weight: 600; fill: #6e6e73; font-variant-numeric: tabular-nums; paint-order: stroke; stroke: #fff; stroke-width: 3px; stroke-linejoin: round; pointer-events: none; }
    /* The thin gap between a stack's causes. */
    .part-gap { stroke: rgba(255, 255, 255, 0.9); stroke-width: 1.5; }
    .timeline { display: flex; }
    .day-axis { flex: none; }
    .day-scroll { flex: 1; min-width: 0; overflow-x: auto; overflow-y: hidden; padding-bottom: 6px; }
    .zero { stroke: rgba(60, 60, 67, 0.32); stroke-width: 1; shape-rendering: crispEdges; }
    .chart-note { font-size: 11px; color: #6e6e73; line-height: 1.45; margin: 6px 0 0; }
    .axis { font-size: 11px; fill: #8e8e93; font-variant-numeric: tabular-nums; letter-spacing: 0; }
    .value { font-size: 11px; fill: #1d1d1f; font-weight: 600; font-variant-numeric: tabular-nums; paint-order: stroke; stroke: #fff; stroke-width: 3px; stroke-linejoin: round; }
    .share { font-weight: 400; fill: #8e8e93; }
    .axis.name { font-size: 12px; fill: #3a3a3c; }
    /* A line's points: a white-centred ring, only drawn on a long line when the pointer is on it. */
    .ring { fill: #fff; stroke-width: 2; }
    .ring.quiet { opacity: 0; }
    .ring.quiet:hover,
    .ring.quiet:has(+ .target:hover) { opacity: 1; }
    .big-value { font-size: 30px; fill: #1d1d1f; font-weight: 650; letter-spacing: -0.025em; font-variant-numeric: tabular-nums; }
    .tile-label { font-size: 11px; fill: #fff; font-weight: 600; }
    .tile-value { font-size: 11px; fill: #fff; opacity: 0.85; }
    .series-legend { display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 8px 0 0 44px; font-size: 12px; color: #1d1d1f; }
    .series-legend li { display: inline-flex; align-items: center; gap: 6px; }
    .segment { font-size: 11px; font-weight: 600; fill: #fff; pointer-events: none; }
    .none { font-size: 0.8125rem; color: #6e6e73; padding: 40px 0; text-align: center; }
    /* The donut: a white disc with a soft shadow under the ring (drawn in the unit circle, so its shadow is measured in it). */
    .donut-disc { filter: drop-shadow(0 0.025px 0.05px rgb(15 23 42 / 0.14)); }
    .donut-total { font-weight: 600; fill: var(--text, #1d1d1f); font-variant-numeric: tabular-nums; }
    .donut-caption { fill: var(--text-muted, #6e6e73); font-weight: 500; letter-spacing: 0.04em; text-transform: uppercase; }
    .pie { display: block; margin: 0 auto; }
    /* A label of the donut, small and quiet: a dot in its segment's colour, its name, and under it its share and amount; a fine line back to the ring. */
    .ring-name { font-size: 12px; font-weight: 500; fill: var(--text, #1d1d1f); }
    .ring-figures { font-size: 11px; fill: var(--text-muted, #8e8e93); font-variant-numeric: tabular-nums; }
    .ring-pct { font-weight: 600; fill: var(--text, #1d1d1f); }
    .ring-sep { fill: #c7c7cc; }
    .ring-leader { stroke: #cdd1d6; stroke-width: 1; stroke-linecap: round; stroke-linejoin: round; }
    .pie path.hit, .pie g.hit { cursor: pointer; }
    .pie .dim { opacity: 0.35; }
    .pie-percent { font-size: 13px; font-weight: 600; pointer-events: none; font-variant-numeric: tabular-nums; }
    /* Labels inside: the slice's name over its share and amount, in the slice's own ink (dark on a light slice, white on a dark one). */
    .in-label { pointer-events: none; font-variant-numeric: tabular-nums; }
    .in-name { font-size: 12px; font-weight: 600; }
    .in-figures { font-size: 11px; font-weight: 500; fill-opacity: 0.8; }
    .in-pct { font-weight: 700; fill-opacity: 1; }
    .in-rest { display: flex; flex-wrap: wrap; justify-content: center; gap: 4px 16px; margin: -4px 12px 4px; padding: 0; list-style: none; font-size: 12px; color: var(--text-muted, #6e6e73); }
    .in-rest li { display: inline-flex; align-items: center; gap: 6px; padding: 2px 4px; border-radius: 6px; }
    .in-rest li.hit { cursor: pointer; }
    .in-rest li.dim { opacity: 0.35; }
    .in-rest .dot { width: 8px; height: 8px; }
    .in-rest b { font-weight: 600; color: var(--text, #1d1d1f); font-variant-numeric: tabular-nums; }
    .in-amount { font-variant-numeric: tabular-nums; }
    .pie-total { font-size: 15px; font-weight: 600; fill: var(--text, #1d1d1f); font-variant-numeric: tabular-nums; }
    .pie-total .donut-caption { font-size: 11px; }
    /* The 3D pie's shadow on the ground, soft and faint. */
    .pie-shadow { fill: rgb(15 23 42 / 0.08); filter: blur(0.02px); }
    .round { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 24px; min-height: 220px; }
    .legend { flex: 1; min-width: 180px; display: flex; flex-direction: column; gap: 4px; max-height: 420px; overflow: auto; }
    .legend li { display: flex; align-items: center; gap: 10px; padding: 3px 4px; border-radius: 6px; font-size: 14px; color: #1d1d1f; }
    .legend .share { width: 46px; text-align: right; color: #8e8e93; font-variant-numeric: tabular-nums; }
    /* The total line's key: a short dashed line, as it is drawn. */
    .dash { width: 18px; height: 0; border-top: 2px dashed; flex: none; }
    .dot { width: 12px; height: 12px; border-radius: 50%; flex: none; }
    .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .num { color: #6e6e73; font-variant-numeric: tabular-nums; white-space: nowrap; }
  `,
})
export class KpiChart {
  readonly points = input.required<ChartPoint[]>();
  /** A stacked column chart's values (each over the same groups): stacked on each other, the first at the bottom. */
  readonly series = input<ChartSeries[]>([]);
  readonly visual = input<KpiVisual>('column');
  /** A column chart of days drawn as a timeline: every day has its place, the days with no rows left empty. */
  readonly timeline = input(false);
  /** On a page (the report export): a timeline's days share the width there is instead of scrolling sideways. */
  readonly fit = input(false);
  readonly decimals = input<number | null>(null);
  readonly label = input('');
  /** A gauge's number, and the goal it is on its way to. */
  readonly value = input<number | null>(null);
  readonly goal = input<number | null>(null);
  /** The groups lit (their keys): the others are dimmed, as Power BI shows what a click on a group keeps. */
  readonly selected = input<readonly string[]>([]);
  /** Whether a click on a group is heard (off in Edit dashboard, where a click picks the tile). */
  readonly pickable = input(false);
  /** A stacked chart's totals as a line over its columns. */
  readonly totalLine = input(false);
  /** Columns and bars named by a zone number take that zone's colour from the Zone Map. */
  readonly zoneColours = input(false);
  /** A pie, donut or 3D pie writes each slice's name and share in the slice itself, not on fine lines out to the sides. */
  readonly labelsInside = input(false);
  /** The total line over the stacks: a dashed dark line with open dots, apart from the red and green parts it adds up. */
  readonly totalColour = '#323130';
  /** A group was clicked; `additive`: with Ctrl / ⌘ / Shift held, to add it to the ones lit. */
  readonly groupClick = output<{ key: string; label: string; additive: boolean }>();

  /** What the pointer is on, written out in full over it: the column's name (the axis may have cut it short) and its values. */
  readonly tip = signal<{ x: number; y: number; title: string; lines: { name?: string; colour?: string; value: string }[] } | null>(null);
  /** The group the pointer is on (its own label, not the tip's title), so the writing over the other groups steps back with them. */
  readonly pointed = signal<string | null>(null);
  private readonly hostEl = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;

  showTip(event: MouseEvent, title: string, lines: { name?: string; colour?: string; value: string }[]) {
    this.pointed.set(title);
    const box = this.hostEl.getBoundingClientRect();
    const x = Math.min(Math.max(event.clientX - box.left, 70), Math.max(70, box.width - 70));
    this.tip.set({ x, y: event.clientY - box.top, title: this.sliceName(title), lines });
  }

  showStackTip(event: MouseEvent, column: { label: string; total: number; parts: { name: string; series: number; value: number }[] }) {
    this.showTip(event, column.label, [
      ...column.parts.map((part) => ({ name: part.name, colour: this.seriesColour(part.name, part.series), value: this.format(part.value) })),
      { name: 'Total', value: this.format(column.total) },
    ]);
  }

  /** How long a line ("x,y x,y …") is: its dashes are that long, so it can draw itself in. */
  lengthOf(points: string) {
    const xy = points.trim().split(/\s+/).map((pair) => pair.split(',').map(Number));
    let length = 0;
    for (let i = 1; i < xy.length; i++) length += Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]);
    return Number.isFinite(length) ? Math.ceil(length) + 1 : 0;
  }

  /**
   * A column's outline: the top corners rounded, the foot square on the baseline (as the best dashboards draw them). Every
   * bar here is drawn so (a column, a stack, a bar on its side, a waterfall's step), its round end where its value reaches.
   */
  topRound(x: number, y: number, w: number, h: number) {
    if (h <= 0) return `M${x} ${y}h${w}z`;
    const r = Math.min(BAR_ROUND, w / 2, h);
    return `M${x} ${y + h}V${y + r}a${r} ${r} 0 0 1 ${r} ${-r}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}V${y + h}z`;
  }

  /** A step down's outline (a waterfall's fall): the bottom corners rounded, where it ends. */
  bottomRound(x: number, y: number, w: number, h: number) {
    if (h <= 0) return `M${x} ${y}h${w}z`;
    const r = Math.min(BAR_ROUND, w / 2, h);
    return `M${x} ${y}V${y + h - r}a${r} ${r} 0 0 0 ${r} ${r}h${w - 2 * r}a${r} ${r} 0 0 0 ${r} ${-r}V${y}z`;
  }

  /** A bar on its side: its far end rounded, its foot square on the axis it grows from. */
  rightRound(x: number, y: number, w: number, h: number) {
    if (w <= 0) return `M${x} ${y}v${h}z`;
    const r = Math.min(BAR_ROUND, h / 2, w);
    return `M${x} ${y}H${x + w - r}a${r} ${r} 0 0 1 ${r} ${r}V${y + h - r}a${r} ${r} 0 0 1 ${-r} ${r}H${x}z`;
  }

  /** Its own name for what it draws by id (a stack's outline), so two charts on a page never take each other's. */
  readonly uid = `kpi-chart-${++chartCount}`;

  /** The hover area of a column: its whole slot, top to bottom (not a bar, so it is a path). */
  slot(x: number, w: number) {
    return `M${x - 2} 0h${w + 4}v${HEIGHT}h${-(w + 4)}z`;
  }

  hideTip() {
    this.tip.set(null);
    this.pointed.set(null);
  }

  /** The pointer is on another group than this one. */
  receded(label: string) {
    const pointed = this.pointed();
    return pointed !== null && pointed !== label;
  }

  /** A click has kept this group (the others are dimmed). */
  lit(key: string | undefined) {
    return this.selected().length > 0 && !this.dim(key);
  }

  readonly height = HEIGHT;
  readonly left = 44;
  readonly labelWidth = 110;
  readonly pieSize = 200;
  readonly width = signal(480);

  constructor() {
    const host = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const observer = new ResizeObserver(() => this.width.set(Math.max(240, Math.floor(host.clientWidth))));
      observer.observe(host);
      destroyRef.onDestroy(() => observer.disconnect());
    });
  }

  hit(key: string | undefined) {
    return this.pickable() && key !== undefined;
  }

  dim(key: string | undefined) {
    return this.selected().length > 0 && (key === undefined || !this.selected().includes(key));
  }

  choose(point: { key?: string; label: string }, event: Event) {
    if (!this.hit(point.key)) return;
    event.stopPropagation();
    const mouse = event as MouseEvent;
    this.groupClick.emit({ key: point.key!, label: point.label, additive: mouse.ctrlKey || mouse.metaKey || mouse.shiftKey });
  }

  readonly seriesColour = seriesColour;

  /** The chart's colour for a group; a zone number (when the chart is of zones) in its zone's colour. */
  zoneColour(label: string) {
    const section = /^\d+$/.test(label.trim()) ? Number(label) : null;
    return this.zoneColours() && section ? sectionPalette(section).bg : this.colour(0);
  }

  colour(index: number) {
    return KPI_PALETTE[index % KPI_PALETTE.length];
  }

  /** A pie's slice colour: a zone number (when the chart is of zones) in its zone's colour, else the palette's. */
  sliceColour(label: string, index: number) {
    const section = /^\d+$/.test(label.trim()) ? Number(label) : null;
    return this.zoneColours() && section ? sectionPalette(section).bg : this.colour(index);
  }

  readonly cos = Math.cos;
  readonly sin = Math.sin;

  /** The writing on a pie slice: dark on a light colour, white on a dark one. */
  inkOf(label: string, index: number) {
    return inkOn(this.sliceColour(label, index));
  }

  /** A pie's slice name: a zone number is "Zone 3". */
  sliceName(label: string) {
    return this.zoneColours() && /^\d+$/.test(label.trim()) ? `Zone ${label.trim()}` : label;
  }

  format(value: number) {
    return formatNumber(value, this.decimals());
  }

  /** `short` for the template. */
  readonly short = short;

  /** At most 12 groups: the largest, then the rest as Other (a trend keeps every one: it's in order). */
  private readonly grouped = computed(() => {
    const points = this.points();
    if (points.length <= MAX_GROUPS || IN_ORDER.includes(this.visual())) return points;
    const sorted = [...points].sort((a, b) => b.value - a.value);
    const rest = sorted.slice(MAX_GROUPS - 1).reduce((sum, point) => sum + point.value, 0);
    return [...sorted.slice(0, MAX_GROUPS - 1), { label: 'Other', value: rest }];
  });

  private readonly scale = computed(() => axisScale(Math.max(0, ...this.grouped().map((point) => point.value))));
  private readonly top = computed(() => this.scale().top);

  readonly ticks = computed(() => {
    const { top, ticks } = this.scale();
    const plot = HEIGHT - 28 - 16;
    return ticks.map((value) => ({ y: 16 + plot - (plot * value) / top, label: tickLabel(value, top) }));
  });

  readonly columns = computed(() => {
    const points = this.grouped();
    const plotWidth = this.width() - this.left - 8;
    const plot = HEIGHT - 28 - 16;
    const slot = plotWidth / points.length;
    const w = Math.max(4, Math.min(64, slot * 0.62));
    const chars = Math.max(4, Math.floor(slot / 6.5));
    const columns = points.map((point, index) => {
      const h = (Math.max(0, point.value) / this.top()) * plot;
      return {
        ...point,
        short: short(point.label, chars),
        x: this.left + slot * index + (slot - w) / 2,
        w,
        h,
        y: 16 + plot - h,
        text: '',
      };
    });
    // Each column's amount, short when the whole numbers would run into each other: in the top of its column when the column holds it
    // (in the column's own ink), else over it.
    const texts = valueLabels(columns.map((column) => column.value), columns.map((column) => column.y), slot, (value) => this.format(value));
    const peak = Math.max(...columns.map((column) => column.value));
    // In the columns only when every amount is narrow enough for its column, so they don't sit some in, some over; a column too short
    // for it keeps its amount over it.
    const narrow = !!texts && texts.every((text, index) => !text || valueWidth(text) + 8 <= columns[index].w);
    return columns.map((column, index) => {
      const text = texts?.[index] ?? '';
      return { ...column, text, peak: column.value === peak, inside: narrow && !!text && column.h >= 24, ink: inkOn(this.zoneColour(column.label)) };
    });
  });

  /** The average of a column chart's groups, as a dashed line across it (three groups or more, where an average says something). */
  readonly average = computed(() => {
    const columns = this.columns();
    if (columns.length < 3 || this.visual() !== 'column') return null;
    const mean = columns.reduce((sum, column) => sum + column.value, 0) / columns.length;
    if (!(mean > 0)) return null;
    const plot = HEIGHT - 28 - 16;
    return { y: 16 + plot - (mean / this.top()) * plot, text: mean >= 10_000 ? compactNumber(mean) : this.format(mean) };
  });

  /** A timeline's room for each of its days: wide enough to name it (a long stretch scrolls sideways); fitted on a page, its share of the width. */
  private daySlot(count: number) {
    return this.fit() ? Math.min(DAY_SLOT, Math.max(1, (this.width() - this.left - 16) / Math.max(count, 1))) : DAY_SLOT;
  }

  /** The days' names, every so many left out when the days are too close to name each (the first always named). */
  private namesEvery(names: string[], slot: number) {
    const every = Math.max(1, Math.ceil(NAME_ROOM / slot));
    if (every === 1) return names;
    // The first, with its year (written from the left edge), is longer: the next name waits one more turn.
    const long = (names[0]?.length ?? 0) > 6;
    return names.map((name, index) => (index % every === 0 && !(long && index === every) ? name : ''));
  }

  /** A timeline: a place of its own for every day, wide enough to name it, so a long stretch scrolls sideways. */
  readonly days = computed(() => {
    const points = this.points();
    const plot = HEIGHT - 28 - 16;
    const scale = axisScale(Math.max(0, ...points.map((point) => point.value)));
    const top = scale.top;
    const slot = this.daySlot(points.length);
    const w = Math.min(40, slot * 0.62);
    const names = this.namesEvery(dayNames(points), slot);
    const placed = points.map((point, index) => {
      const h = point.empty ? 0 : (Math.max(0, point.value) / top) * plot;
      return { ...point, name: names[index], h, y: 16 + plot - h, w, x: 8 + slot * index + (slot - w) / 2, mid: 8 + slot * index + slot / 2 };
    });
    // An empty day has no label (no height: NaN), so it meets none of its neighbours'.
    const texts = valueLabels(placed.map((column) => column.value), placed.map((column) => (column.empty ? Number.NaN : column.y)), slot, (value) => this.format(value));
    const columns = placed.map((column, index) => ({ ...column, text: texts?.[index] ?? '' }));
    return {
      columns,
      values: slot >= VALUE_SLOT && texts !== null,
      // Never narrower than the room there is, so a few days still fill the line.
      width: Math.max(this.width() - this.left, 16 + slot * points.length),
      ticks: scale.ticks.map((value) => ({ y: 16 + plot - (plot * value) / top, label: tickLabel(value, top) })),
    };
  });

  /** A stacked timeline: a place for every day as `days` has it, each day's values on top of each other, the scale to the tallest day. */
  readonly stackDays = computed(() => {
    const series = this.series();
    const first = series[0]?.points ?? [];
    if (!first.length) return null;
    const plot = HEIGHT - 28 - 16;
    const totals = first.map((_, index) => series.reduce((sum, item) => sum + Math.max(0, item.points[index]?.value ?? 0), 0));
    const scale = axisScale(Math.max(0, ...totals));
    const top = scale.top;
    const slot = this.daySlot(first.length);
    const w = Math.min(40, slot * 0.62);
    const names = this.namesEvery(dayNames(first), slot);
    const placed = first.map((point, index) => {
      let base = 16 + plot;
      const parts = series.map((item, seriesIndex) => {
        const value = item.points[index]?.value ?? 0;
        const h = point.empty ? 0 : (Math.max(0, value) / top) * plot;
        base -= h;
        return { series: seriesIndex, name: item.label, value, h, y: base };
      });
      const x = 8 + slot * index;
      return { key: point.key, label: point.label, empty: !!point.empty, name: names[index], total: totals[index], top: base, foot: 16 + plot, w, x: x + (slot - w) / 2, mid: x + slot / 2, parts };
    });
    // Each day's total over it, short when the whole numbers would run into each other (an empty day has none).
    const texts = valueLabels(placed.map((column) => column.total), placed.map((column) => (column.empty || column.total <= 0 ? Number.NaN : column.top)), slot, (value) => this.format(value));
    const columns = placed.map((column, index) => ({ ...column, text: texts?.[index] ?? '', parts: this.partLabels(column.parts, column.w) }));
    return {
      columns,
      names: series.map((item) => item.label),
      values: slot >= VALUE_SLOT && texts !== null,
      width: Math.max(this.width() - this.left, 16 + slot * first.length),
      ticks: scale.ticks.map((value) => ({ y: 16 + plot - (plot * value) / top, label: tickLabel(value, top) })),
    };
  });

  /**
   * A stack's parts, each with its amount to write in it when its column is wide enough (a total's one wide stack): whole, or short (1.2K)
   * when that is what fits; '' when neither fits, the tip then telling it (never rounded to a whole thousand, which would say 3K for 2,6xx).
   */
  private partLabels<T extends { value: number; h: number }>(parts: T[], width: number): (T & { text: string })[] {
    return parts.map((part) => {
      if (part.h < 16) return { ...part, text: '' };
      const text = [this.format(part.value), compactNumber(part.value, 1)].find((candidate) => valueWidth(candidate) + 6 <= width) ?? '';
      return { ...part, text };
    });
  }

  /** The stacked columns: a group's values on top of each other, the scale from 0 to the tallest stack. */
  readonly stack = computed(() => {
    const series = this.series();
    const keys = series[0]?.points.map((point) => point.key) ?? [];
    const labels = series[0]?.points.map((point) => point.label) ?? [];
    if (!labels.length) return null;
    const totals = labels.map((_, index) => series.reduce((sum, item) => sum + Math.max(0, item.points[index]?.value ?? 0), 0));
    const scale = axisScale(Math.max(0, ...totals));
    const top = scale.top;
    const plot = HEIGHT - 28 - 16;
    const slot = (this.width() - this.left - 8) / labels.length;
    const w = Math.max(4, Math.min(labels.length === 1 ? 110 : 64, slot * 0.62));
    const chars = Math.max(4, Math.floor(slot / 6.5));
    const ticks = scale.ticks.map((value) => ({ y: 16 + plot - (plot * value) / top, label: tickLabel(value, top) }));
    const placed = labels.map((label, index) => {
      let base = 16 + plot;
      const parts = series.map((item, seriesIndex) => {
        const value = item.points[index]?.value ?? 0;
        const h = (Math.max(0, value) / top) * plot;
        base -= h;
        return { series: seriesIndex, name: item.label, value, h, y: base };
      });
      return { key: keys[index], label, short: short(label, chars), total: totals[index], top: base, foot: 16 + plot, x: this.left + slot * index + (slot - w) / 2, w, parts };
    });
    // Each stack's total over it, short when the whole numbers would run into each other.
    const texts = valueLabels(placed.map((column) => column.total), placed.map((column) => column.top), slot, (value) => this.format(value));
    const columns = placed.map((column, index) => ({ ...column, text: texts?.[index] ?? '', parts: this.partLabels(column.parts, column.w) }));
    return { ticks, columns, line: columns.map((column) => `${column.x + column.w / 2},${column.top}`).join(' '), names: series.map((item) => item.label) };
  });

  /**
   * A bar chart as the farm reads it: the name of each group on the left (a zone number is "Zone 3"), a bar to a scale that is
   * drawn under it, and at the end of the bar its amount and its share of the total.
   */
  readonly barChart = computed(() => {
    const all = [...this.grouped()].sort((a, b) => b.value - a.value);
    if (!all.length) return null;
    // The top few show; the rest are one row, "… 4 more", with what they come to.
    const folded = all.length > BAR_TOP + 1 ? all.slice(BAR_TOP) : [];
    const points: (ChartPoint & { others?: boolean })[] = folded.length
      ? [...all.slice(0, BAR_TOP), { label: `… ${folded.length} more`, value: folded.reduce((sum, point) => sum + Math.max(0, point.value), 0), others: true }]
      : all;
    const names = points.map((point) => this.sliceName(point.label));
    const left = Math.min(this.width() * 0.36, Math.max(48, Math.max(...names.map((name) => short(name, 16).length)) * 6.8 + 18));
    const total = points.reduce((sum, point) => sum + Math.max(0, point.value), 0) || 1;
    const scale = axisScale(Math.max(0, ...points.map((point) => point.value)));
    const top = scale.top;
    // The room at the end for the longest amount and its share, so the largest bar never runs out of the card.
    const tail = Math.max(...points.map((point) => `${this.format(point.value)} ${Math.round((Math.max(0, point.value) / total) * 100)}%`.length)) * 6.8 + 22;
    const room = Math.max(40, this.width() - left - tail);
    const row = 40;
    const plot = points.length * row;
    const ticks = scale.ticks.map((value) => ({ x: left + (room * value) / top, label: tickLabel(value, top) }));
    const rows = points.map((point, index) => ({
      ...point,
      name: short(names[index], 16),
      share: Math.round((Math.max(0, point.value) / total) * 100),
      size: Math.max(1, (Math.max(0, point.value) / top) * room),
    }));
    return { left, plot, row, thick: 18, ticks, rows, height: plot + 26 };
  });

  readonly dots = computed(() => {
    const points = this.grouped();
    const plotWidth = this.width() - this.left - 20;
    const plot = HEIGHT - 28 - 16;
    // A label is named under every point it has room for: its own width (11px text) and a gap, against the space between points.
    const slot = points.length > 1 ? plotWidth / (points.length - 1) : plotWidth;
    const widest = Math.max(1, ...points.map((point) => short(point.label, 10).length)) * 6.5 + 8;
    const every = Math.max(1, Math.ceil(widest / slot));
    return points.map((point, index) => ({
      ...point,
      short: short(point.label, 10),
      showLabel: index % every === 0,
      x: this.left + 10 + (points.length === 1 ? plotWidth / 2 : (plotWidth * index) / (points.length - 1)),
      y: 16 + plot - (Math.max(0, point.value) / this.top()) * plot,
    }));
  });

  readonly linePath = computed(() => this.dots().map((dot) => `${dot.x},${dot.y}`).join(' '));

  /** The line closed down to the axis: the area under it. */
  readonly areaPath = computed(() => {
    const dots = this.dots();
    if (!dots.length) return '';
    const base = 16 + (HEIGHT - 28 - 16);
    return `${dots[0].x},${base} ${this.linePath()} ${dots[dots.length - 1].x},${base}`;
  });

  /** A waterfall's scale: each step rises or falls from where the one before it ended, then the total. */
  private readonly wf = computed(() => {
    let run = 0;
    const rows = this.grouped().map((point) => {
      const start = run;
      run += point.value;
      return { ...point, start, end: run, total: false };
    });
    rows.push({ label: 'Total', value: run, start: 0, end: run, total: true });
    const levels = rows.flatMap((row) => [row.start, row.end]);
    const hi = niceMax(Math.max(0, ...levels));
    const lo = Math.min(0, ...levels) < 0 ? -niceMax(-Math.min(0, ...levels)) : 0;
    return { rows, hi, lo };
  });

  readonly wfTicks = computed(() => {
    const { hi, lo } = this.wf();
    const plot = HEIGHT - 28 - 16;
    return [0, 1, 2, 3, 4].map((step) => ({
      y: 16 + plot - (plot * step) / 4,
      label: formatNumber(lo + ((hi - lo) * step) / 4, hi - lo < 4 ? 2 : 0),
    }));
  });

  readonly steps = computed(() => {
    const { rows, hi, lo } = this.wf();
    const plot = HEIGHT - 28 - 16;
    const slot = (this.width() - this.left - 8) / rows.length;
    const w = Math.max(4, Math.min(64, slot * 0.62));
    const chars = Math.max(4, Math.floor(slot / 6.5));
    const y = (value: number) => 16 + plot - ((value - lo) / (hi - lo || 1)) * plot;
    return rows.map((row, index) => {
      const top = y(Math.max(row.start, row.end));
      const bottom = y(Math.min(row.start, row.end));
      return {
        ...row,
        short: short(row.label, chars),
        x: this.left + slot * index + (slot - w) / 2,
        w,
        y: top,
        h: Math.max(2, bottom - top),
        colour: row.total ? KPI_PALETTE[0] : row.value >= 0 ? GOOD_COLOR : BAD_COLOR,
      };
    });
  });

  /** A funnel's stages, the largest first, each a bar centred in the room, as wide as its share of the first. */
  readonly stages = computed(() => {
    const points = [...this.points()].filter((point) => point.value > 0).sort((a, b) => b.value - a.value).slice(0, MAX_GROUPS);
    const top = points[0]?.value || 1;
    const room = this.width() - this.labelWidth - 60;
    return points.map((point) => {
      const size = Math.max(2, (point.value / top) * room);
      return { ...point, short: short(point.label, 16), size, x: this.labelWidth + (room - size) / 2, pct: Math.round((point.value / top) * 100) };
    });
  });

  readonly tiles = computed(() =>
    squarify(
      this.grouped().filter((point) => point.value > 0).sort((a, b) => b.value - a.value),
      this.width(),
      HEIGHT,
    ),
  );

  /** A radar: a spoke per group, a ring at each quarter of the biggest value, and the shape the values make. */
  readonly radar = computed(() => {
    const points = this.grouped();
    if (points.length < 3) return null;
    const cx = this.width() / 2;
    const cy = HEIGHT / 2 + 4;
    const radius = HEIGHT / 2 - 36;
    const top = niceMax(Math.max(0, ...points.map((point) => point.value)));
    const at = (index: number, fraction: number) => {
      const angle = -Math.PI / 2 + (2 * Math.PI * index) / points.length;
      return { x: cx + Math.cos(angle) * radius * fraction, y: cy + Math.sin(angle) * radius * fraction, cos: Math.cos(angle) };
    };
    const ring = (fraction: number) => points.map((_, index) => at(index, fraction)).map((p) => `${p.x},${p.y}`).join(' ');
    return {
      cx,
      cy,
      rings: [0.25, 0.5, 0.75, 1].map(ring),
      shape: points.map((point, index) => at(index, Math.max(0, point.value) / top)).map((p) => `${p.x},${p.y}`).join(' '),
      spokes: points.map((point, index) => {
        const end = at(index, 1);
        const label = at(index, 1.14);
        const value = at(index, Math.max(0, point.value) / top);
        return {
          key: point.key,
          label: point.label,
          short: short(point.label, 12),
          value: point.value,
          x2: end.x,
          y2: end.y,
          lx: label.x,
          ly: label.y + 4,
          anchor: label.cos > 0.25 ? 'start' : label.cos < -0.25 ? 'end' : 'middle',
          vx: value.x,
          vy: value.y,
        };
      }),
    };
  });

  /** A gauge: a half dial filled to the value of its top, a tick where the goal is. */
  readonly gaugeData = computed(() => {
    const value = this.value() ?? 0;
    const goal = this.goal();
    const max = niceMax(Math.max(value, goal ?? 0, 0.0001));
    const frac = Math.min(1, Math.max(0, value / max));
    const radius = Math.max(60, Math.min(92, this.width() / 2 - 40));
    const cx = this.width() / 2;
    const cy = 128;
    const point = (fraction: number, r = radius) => ({ x: cx - Math.cos(Math.PI * fraction) * r, y: cy - Math.sin(Math.PI * fraction) * r });
    const end = point(frac);
    const goalFraction = goal === null ? null : Math.min(1, Math.max(0, goal / max));
    const g1 = goalFraction === null ? null : point(goalFraction, radius - 17);
    const g2 = goalFraction === null ? null : point(goalFraction, radius + 17);
    return {
      cx,
      cy,
      r: radius,
      frac,
      track: `M ${cx - radius} ${cy} A ${radius} ${radius} 0 0 1 ${cx + radius} ${cy}`,
      arc: `M ${cx - radius} ${cy} A ${radius} ${radius} 0 0 1 ${end.x} ${end.y}`,
      goal: g1 && g2 ? { x1: g1.x, y1: g1.y, x2: g2.x, y2: g2.y, text: this.format(goal as number) } : null,
      colour: goal === null ? KPI_PALETTE[0] : value >= goal ? GOOD_COLOR : BAD_COLOR,
      valueText: this.format(value),
      maxText: formatNumber(max, max < 4 ? 2 : 0),
    };
  });

  /** What the donut adds up to, written in its hole. */
  readonly donutTotal = computed(() => this.slices().reduce((sum, slice) => sum + slice.value, 0));
  readonly ringRound = DONUT_ROUND;

  readonly slices = computed(() => {
    const points = this.grouped().filter((point) => point.value > 0);
    const total = points.reduce((sum, point) => sum + point.value, 0) || 1;
    let angle = -Math.PI / 2;
    return points.map((point) => {
      const share = point.value / total;
      const start = angle;
      angle += share * Math.PI * 2;
      const end = angle;
      const large = end - start > Math.PI ? 1 : 0;
      const [x1, y1, x2, y2] = [Math.cos(start), Math.sin(start), Math.cos(end), Math.sin(end)];
      const path =
        share >= 0.9999 ? 'M 1 0 A 1 1 0 1 1 -1 0 A 1 1 0 1 1 1 0 Z' : `M 0 0 L ${x1} ${y1} A 1 1 0 ${large} 1 ${x2} ${y2} Z`;
      return { ...point, path, ring: ringPath(start, end), top: tiltedTop(start, end), wall: tiltedWall(start, end), percent: (share * 100).toFixed(share < 0.1 ? 1 : 0), share: (share * 100).toFixed(1), fraction: share, start, end, mid: (start + end) / 2 };
    });
  });

  /** A pie, donut or 3D pie is drawn with its labels round it when the tile is wide enough for them; narrower, with the list beside it. */
  readonly labelled = computed(() => this.width() >= 400 || this.inside());
  readonly round = computed(() => ['pie', 'donut', 'pie3d'].includes(this.visual()));
  /** The labels are in the slices: no room is kept at the sides, so the pie is drawn bigger, at any width. */
  readonly inside = computed(() => this.labelsInside() && this.round() && this.width() >= 200);
  readonly tilt = PIE_TILT;
  readonly depth = PIE_DEPTH;

  /** A 3D pie slice's wall: its colour in shade. */
  wallColour(label: string, index: number) {
    return `color-mix(in srgb, ${this.sliceColour(label, index)} 72%, #1d1d1f)`;
  }

  /** The labelled pie, donut or 3D pie worked out in pixels: as big as the tile allows with room at each side for the labels, each label (its name, share
   *  and amount) on a fine line from its slice, the labels of a side kept apart from top to bottom; a pie's and a 3D pie's total under them. */
  readonly ring = computed(() => {
    const width = this.width();
    const visual = this.visual();
    const slices = this.slices().map((slice) => {
      const rounded = Math.round(slice.fraction * 100);
      return { ...slice, name: this.sliceName(slice.label), amount: this.format(slice.value), pct: rounded < 1 ? '<1' : String(rounded) };
    });
    const sideOf = (mid: number) => (Math.cos(mid) >= 0 ? 1 : -1);
    const perSide = Math.max(1, slices.filter((slice) => sideOf(slice.mid) > 0).length, slices.filter((slice) => sideOf(slice.mid) < 0).length);
    const within = this.inside();
    const r = within ? Math.max(70, Math.min(RING_INSIDE_MAX, (width - 32) / 2)) : Math.max(70, Math.min(RING_MAX, (width - RING_LABELS * 2) / 2));
    // The 3D pie is flattened by its tilt and stands its depth tall; the pie and the 3D pie keep room under them for their total.
    const squash = visual === 'pie3d' ? PIE_TILT : 1;
    const drop = visual === 'pie3d' ? PIE_DEPTH * r : 0;
    const under = visual === 'donut' ? 0 : 30;
    const body = r * squash * 2 + drop;
    const height = Math.round(within ? body + 40 + under : Math.max(body + 40 + under, perSide * RING_GAP + 36));
    const cx = width / 2;
    // The pie's top's middle: the pie (and its wall) and the total under it, in the middle of the height.
    const cy = (height - body - under) / 2 + r * squash;
    // Where a slice's line starts: just off its edge (a donut's ring, a pie's rim, a 3D pie's top rim, or its wall's middle at the front).
    const reach = visual === 'donut' ? DONUT_OUT + 0.05 : 1.04;
    const items = slices.map((slice) => {
      const cos = Math.cos(slice.mid);
      const sin = Math.sin(slice.mid);
      const side = sideOf(slice.mid);
      const from = { x: cx + cos * r * reach, y: cy + sin * r * reach * squash + (sin > 0 ? drop / 2 : 0) };
      // The share in the slice: two thirds of the way out (on a 3D pie, on its top).
      const inside = { x: cx + cos * r * 0.64, y: cy + sin * r * 0.64 * squash };
      // The whole label in the slice: in the donut's ring; in a pie a little nearer the middle, or further out (where a slice is wider)
      // if more of it fits there.
      const { at, fit } = insideSpot(visual, r, slice.end - slice.start, slice.mid, squash, slice.name, `${slice.pct}% · ${slice.amount}`, `${slice.pct}%`);
      const spot = { x: cx + cos * r * at, y: cy + sin * r * at * squash };
      // The label's name line is at y; the line to it meets its dot, 4px above, level with the middle of the name.
      return { ...slice, side, from, inside, spot, fit, want: from.y + 4, y: 0, leader: '', dot: { x: 0, y: 0 }, text: { x: 0, y: 0, anchor: side > 0 ? 'start' : 'end' } };
    });
    for (const side of [1, -1]) {
      const column = items.filter((item) => item.side === side).sort((a, b) => a.want - b.want);
      column.forEach((item, index) => {
        item.y = index ? Math.max(item.want, column[index - 1].y + RING_GAP) : Math.max(item.want, 20);
      });
      for (let index = column.length - 1; index >= 0; index--) {
        const room = height - 24 - (column.length - 1 - index) * RING_GAP;
        column[index].y = Math.min(column[index].y, room);
      }
    }
    for (const item of items) {
      const line = item.y - 4;
      item.dot = { x: cx + item.side * (r + 50), y: line };
      item.text = { x: cx + item.side * (r + 59), y: item.y, anchor: item.side > 0 ? 'start' : 'end' };
      item.leader = `${item.from.x.toFixed(1)},${item.from.y.toFixed(1)} ${(cx + item.side * (r + 24)).toFixed(1)},${line.toFixed(1)} ${(cx + item.side * (r + 44)).toFixed(1)},${line.toFixed(1)}`;
    }
    return { r, cx, cy, height, items, totalY: cy + r * squash + drop + 26 };
  });

  /** With the labels inside, the slices with no room for their name (only their share, or nothing): named in a line under the pie (each with its place, for its colour). */
  readonly thinSlices = computed(() => (this.inside() ? this.ring().items.map((item, index) => ({ ...item, index })).filter((item) => item.fit === 'none' || item.fit === 'share') : []));

  /** Signed comparisons retain a zero baseline. Unlike sums/shares, omitted averages must not be added as Other. */
  readonly comparison = computed(() => {
    const all = this.points().filter((point) => Number.isFinite(point.value)).sort((a, b) => b.value - a.value);
    if (!all.length) return null;
    const points = all.slice(0, MAX_GROUPS);
    const lo = Math.min(0, ...points.map((p) => p.value));
    const hi = Math.max(0, ...points.map((p) => p.value));
    const min = lo < 0 ? -niceMax(-lo) : 0;
    const max = hi > 0 ? niceMax(hi) : min === 0 ? 1 : 0;
    const left = Math.min(this.labelWidth, this.width() * 0.36);
    const right = Math.max(left + 30, this.width() - 66);
    // Normalising first avoids overflowing the range when finite values span both numeric extremes.
    const unit = Math.max(Math.abs(min), Math.abs(max), 1);
    const range = max / unit - min / unit;
    const x = (value: number) => left + ((value / unit - min / unit) / range) * (right - left);
    return {
      left, right, zero: x(0), height: points.length * 28 + 36, omitted: all.length - points.length,
      rows: points.map((point) => ({ ...point, x: x(point.value), short: short(point.label, Math.max(4, Math.floor((left - 8) / 6))) })),
      ticks: [0, 1, 2, 3, 4].map((step) => {
        const fraction = step / 4;
        const value = min * (1 - fraction) + max * fraction;
        return { x: x(value), label: formatNumber(value, max / unit - min / unit < 4 / unit ? 2 : 0) };
      }),
    };
  });

  /** Share charts cannot represent negative contributions. Preserve the full positive total when grouping. */
  private readonly contributions = computed(() => {
    const all = this.points().filter((point) => Number.isFinite(point.value));
    if (all.some((point) => point.value < 0)) return null;
    const positive = all.filter((point) => point.value > 0).sort((a, b) => b.value - a.value);
    const total = positive.reduce((sum, point) => sum + point.value, 0);
    if (!(total > 0) || !Number.isFinite(total)) return null;
    const combined = positive.length > MAX_GROUPS;
    const points = combined
      ? [...positive.slice(0, MAX_GROUPS - 1), { label: 'Other', value: positive.slice(MAX_GROUPS - 1).reduce((sum, point) => sum + point.value, 0) }]
      : positive;
    return { points, total, combined };
  });

  readonly pareto = computed(() => {
    const data = this.contributions();
    if (!data) return null;
    const top = niceMax(Math.max(...data.points.map((point) => point.value)));
    const plot = HEIGHT - 28 - 16;
    const slot = (this.width() - this.left - 44) / data.points.length;
    const w = Math.max(3, Math.min(64, slot * 0.62));
    let cumulative = 0;
    const rows = data.points.map((point, index) => {
      cumulative += point.value;
      const fraction = Math.min(1, cumulative / data.total);
      const h = (point.value / top) * plot;
      const cx = this.left + slot * (index + 0.5);
      return { ...point, x: cx - w / 2, y: 16 + plot - h, w, h, cx, cy: 16 + plot * (1 - fraction), percent: (fraction * 100).toFixed(1), short: short(point.label, Math.max(4, Math.floor(slot / 6.5))) };
    });
    return {
      rows, combined: data.combined, path: rows.map((p) => `${p.cx},${p.cy}`).join(' '),
      ticks: [0, 1, 2, 3, 4].map((step) => ({ y: 16 + plot * (1 - step / 4), label: formatNumber((top * step) / 4, top < 4 ? 2 : 0), percent: step * 25 })),
    };
  });

  readonly polar = computed(() => {
    const data = this.contributions();
    if (!data) return null;
    const max = Math.max(...data.points.map((point) => point.value));
    const angle = (Math.PI * 2) / data.points.length;
    return {
      combined: data.combined,
      sectors: data.points.map((point, index) => {
        // Equal-angle sector area is proportional to radius squared, so use the square root.
        const radius = Math.sqrt(point.value / max);
        const start = -Math.PI / 2 + angle * index;
        const end = start + angle;
        const path = data.points.length === 1
          ? `M ${radius} 0 A ${radius} ${radius} 0 1 1 ${-radius} 0 A ${radius} ${radius} 0 1 1 ${radius} 0 Z`
          : `M 0 0 L ${Math.cos(start) * radius} ${Math.sin(start) * radius} A ${radius} ${radius} 0 ${angle > Math.PI ? 1 : 0} 1 ${Math.cos(end) * radius} ${Math.sin(end) * radius} Z`;
        return { ...point, path, radius, percent: ((point.value / data.total) * 100).toFixed(1) };
      }),
    };
  });
}
