# Memory Traces — Desktop UI Design

**Date**: 2026-02-02
**Goal**: Surface organizational memory features in the desktop app through subtle, contextual micro-interactions — no dedicated page, no new nav items.
**Philosophy**: Invisible intelligence. The AI feels smarter without the user needing to learn a new interface.

---

## Design Decisions

| Decision | Choice | Rationale |
|---|---|---|
| Primary UX pattern | Invisible + contextual hints | Memory should enhance existing surfaces, not create new ones |
| Visual treatment | Ghost text + hover tooltips | Minimal noise, depth on demand |
| Discoverability | TopBar popover (brain icon) | Power users can explore, but it's not in the way |
| Interaction style | Micro-interactions + spring animations | Feels alive and polished without being distracting |

---

## Core Concept: Memory Traces

Every time the AI uses organizational memory, the relevant phrases in its output get a subtle visual treatment. Three surfaces, one consistent interaction pattern.

### The Three Patterns

**Pattern A: Ghost Trace** (chat responses, meeting summaries, suggestion reasoning)

| State | Behavior |
|---|---|
| Idle | Text looks completely normal. Zero visual difference. |
| Container hover | All traced phrases simultaneously fade in a dotted underline. `opacity: 0 → 0.4`, `300ms ease-out`. Signals "there's depth here". |
| Phrase hover | Hovered phrase underline brightens `0.4 → 1.0` in `150ms`. Tooltip fades + slides up `4px` with `200ms spring`. |
| Click | Navigate to source. Current view crossfades, target slides in. |

Tooltip content:
- Source type icon (meeting, decision, topic, task)
- Title
- Date
- "View →" link

**Pattern B: Connection Pill** (meeting detail page)

Small pill below meeting summary: "3 connections" with a soft pulse dot.

| State | Behavior |
|---|---|
| Idle | Pill visible, muted styling. Dot pulses every `3s` (opacity `0.3 → 0.6`). |
| Hover | Pill expands into mini-card (`250ms spring`). Shows linked meetings/decisions as compact list. |
| Click item | Navigate to that meeting/decision. |

Expanded layout:
```
┌──────────────────────────────────┐
│  Connected Meetings & Decisions  │
│                                  │
│  [meeting] Sprint Planning  Jan 20│
│  [decision] Adopt Jest      Jan 18│
│  [meeting] Tech Review      Jan 15│
└──────────────────────────────────┘
```

Items stagger in `50ms` each. Height auto-animates via framer-motion `layout`.

**Pattern C: Memory Popover** (TopBar icon)

Small brain/sparkle icon in TopBar. The only "dedicated" memory surface.

| State | Behavior |
|---|---|
| Idle | Icon with breathing glow (`4s` cycle, opacity `0.3 → 0.6`). Glow intensity increases on recent memory updates. |
| Click | Popover slides down `8px` from icon (`200ms spring`, stiffness `300`, damping `24`). |

Popover layout (`320px` wide):
```
┌──────────────────────────────┐
│  Your Org's Memory     ·  x │
├──────────────────────────────┤
│  Terminology                 │
│  [React] [Sprint] [OKR] ... │   max 8 tags, "+N more"
├──────────────────────────────┤
│  Active Topics               │
│  · API Migration        12+  │   topic + mentions + trend arrow
│  · Q1 Planning           8=  │
│  · Auth Refactor         5-  │
├──────────────────────────────┤
│  Memory Health               │
│  ████████████░░  847 nodes   │   progress bar
│  Long-term: 612 · Short: 235│
├──────────────────────────────┤
│  Last learned: 2h ago        │   muted footer
└──────────────────────────────┘
```

Animations: Tags stagger-fade in (`30ms` each). Health bar fills with `600ms ease-out`. Topic list fades in `200ms`.

---

## Data Flow

### Backend (Gateway)

The `MemoryInjectorService` already returns `sources: string[]` and `structuredContext` for every AI call. One addition:

**New type**: `MemoryTrace`
```typescript
interface MemoryTrace {
  id: string;
  type: 'meeting' | 'decision' | 'topic' | 'task' | 'outcome';
  title: string;
  date: string;
  phrase?: string; // key phrase this informed (AI-determined, optional)
}
```

**Chat responses**: LLM annotates its response with `[[trace:id]]` inline markers. Frontend parses and renders as ghost traces.

**Non-chat surfaces** (summaries, suggestions): Traces matched by keyword overlap between source content and displayed text. No LLM annotation needed.

**Existing endpoints used**:
- `POST /internal/context/memory` — already returns `sources[]` and `structuredContext`. Add `traces: MemoryTrace[]` to response.
- `GET /api/insights/memory/profile` — org terminology, topics, preferences. Used by popover.
- `GET /api/insights/memory/health` — node counts, tier distribution. Used by popover.

**No new endpoints. No new WebSocket events. No new polling.** Memory data rides on existing API calls.

### Desktop App (Renderer)

**New IPC handler**: `window.collabute.memory.getOrgSummary()` — calls profile + health endpoints. Cached `staleTime: 5 * 60 * 1000` (5 min).

**Chat hook enhancement**: Existing `useChat` response type gains `traces: MemoryTrace[]`. Traces appended as final streaming chunk.

**Meeting detail enhancement**: Existing `useMeeting` response gains `relatedConnections` from gateway (piggybacked on meeting fetch).

---

## Component Architecture

### New Components

```
src/renderer/components/memory/
├── memory-trace-text.tsx       # Core: wraps AI text, parses markers, renders ghost underlines
├── memory-trace-tooltip.tsx    # Tooltip: icon + title + date + "View →"
├── memory-popover.tsx          # TopBar: brain icon + org summary popover
├── connection-pill.tsx         # Meeting detail: expandable connections pill
└── use-memory-traces.ts        # Hook: parses [[trace:id]] markers from text
```

### Modified Components

| Component | Change |
|---|---|
| `chat/chat-message.tsx` | Wrap AI response text in `<MemoryTraceText>` |
| `meetings/meeting-detail-minimal.tsx` | Add `<ConnectionPill>` below summary |
| `tasks/` (suggestion card) | Wrap reasoning text in `<MemoryTraceText>` |
| `layout/top-bar.tsx` | Add `<MemoryPopover>` icon before notifications bell |

### New Hooks

| Hook | Purpose |
|---|---|
| `use-memory-traces.ts` | Parse `[[trace:id]]` markers, return segments + trace map |
| `use-org-memory.ts` | React Query hook for `memory.getOrgSummary()` |

---

## MemoryTraceText — Core Component

The heart of the system. Takes raw AI text with `[[trace:id]]` markers and renders interactive ghost underlines.

```typescript
interface MemoryTraceTextProps {
  text: string;
  traces: MemoryTrace[];
  onNavigate?: (trace: MemoryTrace) => void;
}
```

**Render logic**:
1. `useMemoryTraces(text, traces)` — parse text, split on `[[trace:id]]` markers, return `Segment[]`
2. Each traced segment wrapped in `<motion.span>` with `data-trace-id`
3. Container `onMouseEnter` → all traced spans animate underline in (`opacity 0 → 0.4`)
4. Span `onMouseEnter` → brighten that span (`opacity 1.0`) + show `<MemoryTraceTooltip>` via `AnimatePresence`
5. Span `onClick` → `onNavigate(trace)`

**Underline styling**:
```css
border-bottom: 1px dotted currentColor;
/* Idle: opacity 0 */
/* Container hover: opacity 0.4 */
/* Span hover: opacity 1.0 */
/* Transition via framer-motion */
```

**Tooltip** (`MemoryTraceTooltip`):
```
┌─────────────────────────┐
│ [icon] Sprint Planning  │
│ January 20, 2026        │
│ View →                  │
└─────────────────────────┘
```
- Positioned above the phrase, centered
- `AnimatePresence` with `initial={{ opacity: 0, y: 4 }}`, `animate={{ opacity: 1, y: 0 }}`
- Spring transition: `duration: 0.2, type: "spring"`
- Max width `240px`, dark elevated bg (`bg-neutral-800`), rounded-lg, shadow-lg

---

## MemoryPopover — TopBar Entry Point

```typescript
interface OrgMemorySummary {
  terminology: string[];
  activeTopics: { name: string; mentions: number; trend: 'up' | 'down' | 'stable' }[];
  health: { totalNodes: number; longTerm: number; shortTerm: number };
  lastUpdated: string;
}
```

**Icon animation** (breathing glow):
```typescript
<motion.div
  animate={{ opacity: [0.3, 0.6, 0.3] }}
  transition={{ duration: 4, repeat: Infinity, ease: "easeInOut" }}
>
  <Brain size={16} />
</motion.div>
```

**Popover animation**:
```typescript
<motion.div
  initial={{ opacity: 0, y: -8, scale: 0.96 }}
  animate={{ opacity: 1, y: 0, scale: 1 }}
  exit={{ opacity: 0, y: -4, scale: 0.98 }}
  transition={{ type: "spring", stiffness: 300, damping: 24 }}
>
```

**Health bar**: Fills from 0% to actual percentage on mount (`600ms ease-out`). Long-term portion in accent blue, short-term in muted gray.

**Terminology tags**: Stagger fade-in, `30ms` per tag.
```typescript
tags.map((tag, i) => (
  <motion.span
    key={tag}
    initial={{ opacity: 0, scale: 0.8 }}
    animate={{ opacity: 1, scale: 1 }}
    transition={{ delay: i * 0.03 }}
  />
))
```

---

## ConnectionPill — Meeting Detail

```typescript
interface ConnectionPillProps {
  connections: {
    id: string;
    type: 'meeting' | 'decision';
    title: string;
    date: string;
  }[];
  onNavigate?: (id: string, type: string) => void;
}
```

**Collapsed state**: Pill with pulse dot + count text.

**Pulse animation**:
```typescript
<motion.span
  animate={{ opacity: [0.3, 0.8, 0.3] }}
  transition={{ duration: 3, repeat: Infinity }}
  className="w-1.5 h-1.5 rounded-full bg-accent"
/>
```

**Expand animation**: `framer-motion` `layout` prop on container. `AnimatePresence` for list items with staggered entry (`50ms` per item, slide up `8px` + fade in).

---

## Styling Constants

All memory-related styling uses these tokens for consistency:

```typescript
const MEMORY_STYLES = {
  // Ghost trace underline
  traceUnderline: 'border-b border-dotted border-current',
  traceIdleOpacity: 0,
  traceContainerHoverOpacity: 0.4,
  traceHoverOpacity: 1.0,

  // Tooltip
  tooltipBg: 'bg-neutral-800',
  tooltipBorder: 'border border-neutral-700',
  tooltipShadow: 'shadow-lg',

  // Popover
  popoverWidth: 320,
  popoverBg: 'bg-neutral-900',

  // Connection pill
  pillBg: 'bg-neutral-800/50',
  pillHoverBg: 'bg-neutral-800',

  // Timing
  underlineFadeIn: 300,
  tooltipSpring: { type: 'spring', stiffness: 300, damping: 24 },
  staggerDelay: 30,
  healthBarDuration: 600,
} as const;
```

---

## Implementation Order

1. **Gateway**: Add `traces: MemoryTrace[]` to `MemoryInjectionResponse`. Populate from existing `sources` array.
2. **Gateway**: Add `[[trace:id]]` marker instruction to chat system prompts. Parse and validate in response.
3. **Desktop**: Create `use-memory-traces.ts` hook (pure parsing, no API).
4. **Desktop**: Create `MemoryTraceText` + `MemoryTraceTooltip` components.
5. **Desktop**: Wire into `chat-message.tsx` — chat responses get ghost traces.
6. **Desktop**: Create `use-org-memory.ts` hook + IPC handler.
7. **Desktop**: Create `MemoryPopover`, add to TopBar.
8. **Desktop**: Create `ConnectionPill`, add to meeting detail.
9. **Desktop**: Wire traces into task suggestion cards.

Steps 1-2 (gateway) are independent of 3-9 (desktop). Steps 3-5 form the core — everything else builds on that.

---

## Edge Cases

| Case | Handling |
|---|---|
| No traces returned | `MemoryTraceText` renders plain text, zero visual difference |
| Neo4j unavailable | Gateway returns empty traces array, UI degrades to no-trace mode |
| Trace source deleted | Tooltip shows title + date but "View →" is hidden. No broken navigation. |
| Long AI response with many traces | Cap at 8 traces per response. Beyond that, show only highest-confidence. |
| Popover while memory loading | Skeleton shimmer for each section (tags, topics, health bar) |
| Org has no memory yet (new org) | Popover shows friendly empty state: "Memory builds as you use Collabute" |
| Mobile/touch (future) | Ghost traces become tap targets. Tooltip becomes bottom sheet. |
