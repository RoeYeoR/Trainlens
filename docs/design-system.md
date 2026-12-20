# TrainLens design system

A calm, data-first look: neutral surfaces, one blue for action and data, and color used
for meaning, not decoration. Every value below is a CSS custom property in
`public/index.html`; components use the role names, never raw hex.

## Principles

1. **Data first.** Numbers are the largest thing on the page. Labels are quiet.
2. **Color means something.** Blue = action and primary data. Status colors appear only
   with an icon and a label, never alone.
3. **One idea per card.** Each card answers one question: *How much? How hard? How is my
   body responding? Is the pipeline healthy?*
4. **Light and dark are both designed.** Dark mode has its own steps, not an inverted page.

## Color

| Role | Light | Dark | Use |
|---|---|---|---|
| `--bg` page | `#f6f7f9` | `#0d1014` | page plane |
| `--surface` | `#ffffff` | `#161a20` | cards, chart surface |
| `--surface-2` | `#f1f3f6` | `#1e232b` | inset areas, assistant bubbles |
| `--line` | `#e4e7ec` | `#2a3038` | hairlines, gridlines |
| `--text` | `#14181f` | `#eceff3` | primary ink |
| `--text-2` | `#5b6573` | `#9aa4b2` | labels, axes, secondary ink |
| `--brand` | `#1b64be` | `#338ced` | buttons, links, focus (white text on light: 5.9:1) |
| `--brand-soft` | `#e8f1fc` | `#16273d` | selected chips, user highlights |

**Data series** (validated with the dataviz palette checker, adjacent CVD ΔE ≥ 26):

| Series | Light | Dark |
|---|---|---|
| Daily load (bars) | `#257de0` | `#338ced` |
| 7-day average (line) | `#f47230` | `#e76624` |

The light orange is 2.88:1 on white, so the chart carries a direct label and a
"Show data" table as relief.

**Status** (fixed, always icon + label):

| Status | Color | Load zone | Signal kinds |
|---|---|---|---|
| good | `#0aac23` | optimal | - |
| warning | `#fbb315` | caution | low sleep |
| serious | `#f18a59` | - | resting HR, HRV drop |
| critical | `#dc3c3d` | high-risk | load spike |
| neutral | `--text-2` | detraining | - |

## Typography

- **UI and numbers:** Inter (400/500/600/700), falling back to the system sans.
  `tabular-nums` only where columns must align (tables, axes).
- **Technical text:** JetBrains Mono for pipeline output and error messages.

| Token | Size / line | Weight | Use |
|---|---|---|---|
| display | 32 / 38 | 600 | KPI values |
| title | 20 / 28 | 600 | page title |
| heading | 15 / 22 | 600 | card titles |
| body | 14 / 21 | 400 | text, tables |
| small | 13 / 18 | 400-500 | deltas, captions |
| label | 12 / 16 | 500, +0.02em | eyebrows, axis ticks |

## Space, shape, depth

- **Spacing:** 4px base: 4, 8, 12, 16, 20, 24, 32. Card padding 20, grid gap 16.
- **Radius:** 6 controls, 12 cards, 999 pills and chips.
- **Depth:** hairline border plus `0 1px 2px rgb(16 24 40 / .05)`; no heavy shadows.
- **Focus:** 2px `--brand` ring with 2px offset on every interactive element.
- **Layout:** 1280px max width, content plus a 400px sticky coach column; one column
  below 960px.

## Components

- **KPI tile:** label, display value, delta (▲/▼ plus text, never color alone).
- **Load gauge:** the ratio placed on a 0-2 scale with the four zones drawn, plus a status pill.
- **Training load chart:** 28 daily bars with a 7-day average line, one y-axis, hover
  tooltip per day, legend, direct label on the line end, "Show data" table.
- **Signal row:** status icon, readable label ("Resting HR elevated"), date, detail.
- **Session table:** sport icon, numeric columns right-aligned with tabular figures.
- **Failure lab:** toggle chips for the faults, a run button, and the last run's outcome
  as small metrics (queued, duplicates dropped, retries, dead-lettered).
- **Coach:** suggestion chips, user and assistant bubbles, markdown replies, typing state.
