# Memory Traces Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Surface organizational memory in the desktop app through ghost-text hover traces, a connection pill on meeting detail, and an org memory popover in the TopBar.

**Architecture:** Gateway adds `traces: MemoryTrace[]` to its existing `MemoryInjectionResponse`. Desktop parses traces and renders interactive hover targets using framer-motion. No new pages — memory surfaces contextually on existing views.

**Tech Stack:** NestJS (gateway), React 18 + TypeScript + framer-motion 12 + Tailwind + shadcn (desktop), React Query v5, Electron IPC

**Repos:**
- Gateway: `/Users/behroozshahabedin/Documents/builds/collabute-gateway`
- Desktop: `/Users/behroozshahabedin/Documents/builds/collabute-desktop`

---

## Task 1: Add MemoryTrace Type to Gateway

**Files:**
- Modify: `collabute-gateway/src/context-graph/interfaces/memory-injection.interface.ts`

**Step 1: Add the MemoryTrace interface**

After the `UserPatternData` interface, add:

```typescript
export interface MemoryTrace {
  id: string;
  type: 'meeting' | 'decision' | 'topic' | 'task' | 'outcome';
  title: string;
  date: string;
  /** Key phrase this memory informed (optional, for inline trace matching) */
  phrase?: string;
}
```

**Step 2: Add traces to MemoryInjectionResponse**

Add `traces: MemoryTrace[]` to the `MemoryInjectionResponse` interface, after `sources`:

```typescript
export interface MemoryInjectionResponse {
  systemPromptAddendum: string;
  structuredContext: {
    orgContext?: OrganizationContextData;
    recentDecisions?: DecisionContext[];
    relatedMeetings?: MeetingContext[];
    relatedTopics?: TopicContext[];
    userPatterns?: UserPatternData;
    relatedTasks?: TaskContext[];
  };
  confidence: number;
  sources: string[];
  /** Lightweight metadata about each memory source used, for UI attribution */
  traces: MemoryTrace[];
}
```

**Step 3: Verify types compile**

Run: `cd /Users/behroozshahabedin/Documents/builds/collabute-gateway && bunx tsc --noEmit`
Expected: Type errors in memory-injector.service.ts (missing `traces` in return values)

---

## Task 2: Populate Traces in Memory Injector

**Files:**
- Modify: `collabute-gateway/src/context-graph/services/memory-injector.service.ts`

**Step 1: Add a `buildTraces` helper method**

Add a private method that converts the existing structured context into `MemoryTrace[]`:

```typescript
private buildTraces(ctx: MemoryInjectionResponse['structuredContext']): MemoryTrace[] {
  const traces: MemoryTrace[] = [];

  if (ctx.recentDecisions) {
    for (const d of ctx.recentDecisions) {
      traces.push({
        id: d.id,
        type: 'decision',
        title: d.title,
        date: d.madeAt ?? '',
        phrase: d.title,
      });
    }
  }

  if (ctx.relatedMeetings) {
    for (const m of ctx.relatedMeetings) {
      traces.push({
        id: m.id,
        type: 'meeting',
        title: m.title,
        date: m.date ?? '',
      });
    }
  }

  if (ctx.relatedTopics) {
    for (const t of ctx.relatedTopics) {
      traces.push({
        id: t.id ?? t.name,
        type: 'topic',
        title: t.name,
        date: '',
        phrase: t.name,
      });
    }
  }

  if (ctx.relatedTasks) {
    for (const t of ctx.relatedTasks) {
      traces.push({
        id: t.id,
        type: 'task',
        title: t.title,
        date: '',
      });
    }
  }

  return traces;
}
```

**Step 2: Add `traces` to every handler return**

In each intent handler's return statement, add the `traces` field. The pattern is the same for all handlers — add after `sources`:

```typescript
traces: this.buildTraces(structuredContext),
```

Also update `emptyResponse()` to include `traces: []`.

**Step 3: Import MemoryTrace**

Add `MemoryTrace` to the import from `../interfaces/memory-injection.interface`.

**Step 4: Verify types compile**

Run: `cd /Users/behroozshahabedin/Documents/builds/collabute-gateway && bunx tsc --noEmit`
Expected: PASS (0 errors)

**Step 5: Commit**

```bash
cd /Users/behroozshahabedin/Documents/builds/collabute-gateway
git add src/context-graph/interfaces/memory-injection.interface.ts src/context-graph/services/memory-injector.service.ts
git commit -m "feat: add MemoryTrace type and populate traces in injection response"
```

---

## Task 3: Add Memory Types to Desktop Shared Types

**Files:**
- Modify: `collabute-desktop/src/shared/types/index.ts`

**Step 1: Add MemoryTrace and OrgMemorySummary types**

At the end of the file, add:

```typescript
// ─── Memory Traces ──────────────────────────────────────────

export interface MemoryTrace {
  id: string;
  type: 'meeting' | 'decision' | 'topic' | 'task' | 'outcome';
  title: string;
  date: string;
  phrase?: string;
}

export interface OrgMemorySummary {
  terminology: string[];
  commonTopics: string[];
  priorityBias: string;
  lastUpdated: string;
  health: {
    totalNodes: number;
    longTerm: number;
    shortTerm: number;
  };
  activeTopics: {
    name: string;
    mentions: number;
    trend: 'up' | 'down' | 'stable';
  }[];
}

export interface MeetingConnection {
  id: string;
  type: 'meeting' | 'decision';
  title: string;
  date: string;
}
```

**Step 2: Verify types compile**

Run: `cd /Users/behroozshahabedin/Documents/builds/collabute-desktop && bunx tsc --noEmit`
Expected: PASS

---

## Task 4: Add Memory IPC Bridge + Handler

**Files:**
- Modify: `collabute-desktop/src/preload/index.ts`
- Modify: `collabute-desktop/src/main/ipc/handlers.ts`

**Step 1: Add IPC channel**

In `src/shared/types/index.ts`, add to the IPC channels section:

```typescript
export type MemoryIpcChannels = {
  'memory:get-org-summary': () => Promise<OrgMemorySummary | null>;
  'memory:get-meeting-connections': (meetingId: string) => Promise<MeetingConnection[]>;
};
```

**Step 2: Add preload bridge**

In `src/preload/index.ts`, add to the `contextBridge.exposeInMainWorld` object:

```typescript
memory: {
  getOrgSummary: (): Promise<OrgMemorySummary | null> =>
    ipcRenderer.invoke('memory:get-org-summary'),
  getMeetingConnections: (meetingId: string): Promise<MeetingConnection[]> =>
    ipcRenderer.invoke('memory:get-meeting-connections', meetingId),
},
```

**Step 3: Add IPC handler in handlers.ts**

In `src/main/ipc/handlers.ts`, add handlers that call the gateway API:

```typescript
ipcMain.handle('memory:get-org-summary', async () => {
  try {
    const tokens = authService.getTokens();
    if (!tokens) return null;

    const [profileRes, healthRes] = await Promise.all([
      fetch(`${API_BASE_URL}/api/insights/memory/profile`, {
        headers: { Authorization: `Bearer ${tokens.accessToken}` },
      }),
      fetch(`${API_BASE_URL}/api/insights/memory/health`, {
        headers: { Authorization: `Bearer ${tokens.accessToken}` },
      }),
    ]);

    if (!profileRes.ok || !healthRes.ok) return null;

    const profile = await profileRes.json();
    const health = await healthRes.json();

    const longTerm = health.tierDistribution?.find((t: { tier: string }) => t.tier === 'long')?.count ?? 0;
    const shortTerm = health.tierDistribution?.find((t: { tier: string }) => t.tier === 'short')?.count ?? 0;

    return {
      terminology: profile.terminology ?? [],
      commonTopics: profile.commonTopics ?? [],
      priorityBias: profile.priorityBias ?? 'neutral',
      lastUpdated: profile.lastUpdated ?? '',
      health: {
        totalNodes: health.totalNodes ?? 0,
        longTerm,
        shortTerm,
      },
      activeTopics: (profile.commonTopics ?? []).map((name: string, i: number) => ({
        name,
        mentions: 0,
        trend: 'stable' as const,
      })),
    };
  } catch {
    return null;
  }
});

ipcMain.handle('memory:get-meeting-connections', async (_event, meetingId: string) => {
  try {
    const tokens = authService.getTokens();
    if (!tokens) return [];

    // Use the internal context endpoint to get related meetings/decisions
    const res = await fetch(`${API_BASE_URL}/api/insights/memory?days=90`, {
      headers: { Authorization: `Bearer ${tokens.accessToken}` },
    });

    if (!res.ok) return [];
    // For now return empty — will be populated when gateway adds meeting-specific connections
    return [];
  } catch {
    return [];
  }
});
```

**Step 4: Add type declaration for window.collabute.memory**

In the relevant type declaration file (or preload types), ensure the renderer knows about `window.collabute.memory`.

**Step 5: Verify compile**

Run: `cd /Users/behroozshahabedin/Documents/builds/collabute-desktop && bunx tsc --noEmit`
Expected: PASS

**Step 6: Commit**

```bash
cd /Users/behroozshahabedin/Documents/builds/collabute-desktop
git add -A
git commit -m "feat: add memory IPC bridge and handlers"
```

---

## Task 5: Create useOrgMemory Hook

**Files:**
- Create: `collabute-desktop/src/renderer/hooks/use-org-memory.ts`
- Modify: `collabute-desktop/src/renderer/hooks/index.ts`

**Step 1: Create the hook**

```typescript
import { useQuery } from '@tanstack/react-query';
import type { OrgMemorySummary } from '../../shared/types';

export const memoryKeys = {
  all: ['memory'] as const,
  orgSummary: () => [...memoryKeys.all, 'org-summary'] as const,
  connections: (meetingId: string) => [...memoryKeys.all, 'connections', meetingId] as const,
};

export function useOrgMemory() {
  return useQuery({
    queryKey: memoryKeys.orgSummary(),
    queryFn: () => window.collabute.memory.getOrgSummary(),
    staleTime: 5 * 60 * 1000, // 5 minutes
    retry: 1,
  });
}

export function useMeetingConnections(meetingId: string) {
  return useQuery({
    queryKey: memoryKeys.connections(meetingId),
    queryFn: () => window.collabute.memory.getMeetingConnections(meetingId),
    staleTime: 5 * 60 * 1000,
    enabled: !!meetingId,
    retry: 1,
  });
}
```

**Step 2: Export from hooks/index.ts**

Add to `src/renderer/hooks/index.ts`:

```typescript
export { memoryKeys, useOrgMemory, useMeetingConnections } from './use-org-memory';
```

**Step 3: Commit**

```bash
cd /Users/behroozshahabedin/Documents/builds/collabute-desktop
git add src/renderer/hooks/use-org-memory.ts src/renderer/hooks/index.ts
git commit -m "feat: add useOrgMemory and useMeetingConnections hooks"
```

---

## Task 6: Create useMemoryTraces Hook (Parser)

**Files:**
- Create: `collabute-desktop/src/renderer/components/memory/use-memory-traces.ts`

**Step 1: Create the parser hook**

This hook takes raw AI text with `[[trace:id]]` markers and returns parsed segments.

```typescript
import { useMemo } from 'react';
import type { MemoryTrace } from '../../../shared/types';

export interface TracedSegment {
  text: string;
  trace?: MemoryTrace;
}

const TRACE_PATTERN = /\[\[trace:([^\]]+)\]\]/g;

/** Parse AI text containing [[trace:id]] markers into segments with trace metadata */
export function useMemoryTraces(
  text: string,
  traces: MemoryTrace[],
): TracedSegment[] {
  return useMemo(() => {
    if (!traces.length) return [{ text }];

    const traceMap = new Map(traces.map((t) => [t.id, t]));
    const segments: TracedSegment[] = [];
    let lastIndex = 0;

    // First: handle explicit [[trace:id]] markers
    const markerRegex = new RegExp(TRACE_PATTERN);
    let match: RegExpExecArray | null;
    const processedText = text;

    while ((match = markerRegex.exec(processedText)) !== null) {
      const traceId = match[1];
      const trace = traceMap.get(traceId);

      // Add text before marker
      if (match.index > lastIndex) {
        segments.push({ text: processedText.slice(lastIndex, match.index) });
      }

      // The traced phrase: use trace.phrase if available, otherwise skip marker
      if (trace?.phrase) {
        // Find the phrase in the text after the marker
        const afterMarker = processedText.indexOf(trace.phrase, match.index + match[0].length);
        if (afterMarker !== -1) {
          // Text between marker and phrase
          if (afterMarker > match.index + match[0].length) {
            segments.push({ text: processedText.slice(match.index + match[0].length, afterMarker) });
          }
          segments.push({ text: trace.phrase, trace });
          lastIndex = afterMarker + trace.phrase.length;
        } else {
          lastIndex = match.index + match[0].length;
        }
      } else {
        lastIndex = match.index + match[0].length;
      }
    }

    // If no markers found, try phrase matching as fallback
    if (segments.length === 0) {
      return buildPhraseMatchSegments(text, traces);
    }

    // Remaining text
    if (lastIndex < processedText.length) {
      segments.push({ text: processedText.slice(lastIndex) });
    }

    return segments.length > 0 ? segments : [{ text }];
  }, [text, traces]);
}

/** Fallback: match trace phrases directly in text (for non-chat surfaces like summaries) */
function buildPhraseMatchSegments(
  text: string,
  traces: MemoryTrace[],
): TracedSegment[] {
  // Only match traces that have phrases
  const phraseTraces = traces.filter((t) => t.phrase && t.phrase.length >= 3);
  if (!phraseTraces.length) return [{ text }];

  // Sort by phrase length descending (match longer phrases first)
  phraseTraces.sort((a, b) => (b.phrase?.length ?? 0) - (a.phrase?.length ?? 0));

  // Find all match positions
  const matches: { start: number; end: number; trace: MemoryTrace }[] = [];
  for (const trace of phraseTraces) {
    const phrase = trace.phrase!;
    const idx = text.toLowerCase().indexOf(phrase.toLowerCase());
    if (idx !== -1) {
      // Check no overlap with existing matches
      const overlaps = matches.some(
        (m) => idx < m.end && idx + phrase.length > m.start,
      );
      if (!overlaps) {
        matches.push({ start: idx, end: idx + phrase.length, trace });
      }
    }
  }

  if (!matches.length) return [{ text }];

  // Sort by position
  matches.sort((a, b) => a.start - b.start);

  // Build segments
  const segments: TracedSegment[] = [];
  let cursor = 0;

  for (const m of matches) {
    if (m.start > cursor) {
      segments.push({ text: text.slice(cursor, m.start) });
    }
    segments.push({ text: text.slice(m.start, m.end), trace: m.trace });
    cursor = m.end;
  }

  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor) });
  }

  return segments;
}
```

**Step 2: Commit**

```bash
cd /Users/behroozshahabedin/Documents/builds/collabute-desktop
git add src/renderer/components/memory/use-memory-traces.ts
git commit -m "feat: add useMemoryTraces parser hook"
```

---

## Task 7: Create MemoryTraceTooltip Component

**Files:**
- Create: `collabute-desktop/src/renderer/components/memory/memory-trace-tooltip.tsx`

**Step 1: Create the tooltip component**

```typescript
import { motion } from 'framer-motion';
import {
  VideoCamera,
  Scales,
  Tag,
  ListChecks,
  Target,
  ArrowRight,
} from '@phosphor-icons/react';
import type { MemoryTrace } from '../../../shared/types';
import { cn } from '../../lib/utils';

const ICON_MAP = {
  meeting: VideoCamera,
  decision: Scales,
  topic: Tag,
  task: ListChecks,
  outcome: Target,
} as const;

interface MemoryTraceTooltipProps {
  trace: MemoryTrace;
  onNavigate?: (trace: MemoryTrace) => void;
}

export function MemoryTraceTooltip({ trace, onNavigate }: MemoryTraceTooltipProps) {
  const Icon = ICON_MAP[trace.type] ?? Tag;

  const formattedDate = trace.date
    ? new Date(trace.date).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    : null;

  return (
    <motion.div
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 2 }}
      transition={{ type: 'spring', stiffness: 300, damping: 24 }}
      className={cn(
        'absolute bottom-full left-1/2 -translate-x-1/2 mb-2 z-50',
        'bg-neutral-800 border border-neutral-700 rounded-lg shadow-lg',
        'px-3 py-2 max-w-[240px] pointer-events-auto',
      )}
      onClick={(e) => {
        e.stopPropagation();
        onNavigate?.(trace);
      }}
    >
      <div className="flex items-center gap-2">
        <Icon size={14} weight="bold" className="text-neutral-400 shrink-0" />
        <span className="text-[12px] font-medium text-neutral-200 truncate">
          {trace.title}
        </span>
      </div>
      {formattedDate && (
        <p className="text-[11px] text-neutral-500 mt-0.5 ml-[22px]">
          {formattedDate}
        </p>
      )}
      {onNavigate && (
        <div className="flex items-center gap-1 mt-1.5 ml-[22px]">
          <span className="text-[11px] text-blue-400 hover:text-blue-300 cursor-pointer">
            View
          </span>
          <ArrowRight size={10} className="text-blue-400" />
        </div>
      )}
    </motion.div>
  );
}
```

**Step 2: Commit**

```bash
cd /Users/behroozshahabedin/Documents/builds/collabute-desktop
git add src/renderer/components/memory/memory-trace-tooltip.tsx
git commit -m "feat: add MemoryTraceTooltip component"
```

---

## Task 8: Create MemoryTraceText Component

**Files:**
- Create: `collabute-desktop/src/renderer/components/memory/memory-trace-text.tsx`

**Step 1: Create the core component**

```typescript
import { useState, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import type { MemoryTrace } from '../../../shared/types';
import { useMemoryTraces } from './use-memory-traces';
import { MemoryTraceTooltip } from './memory-trace-tooltip';
import { cn } from '../../lib/utils';

interface MemoryTraceTextProps {
  text: string;
  traces: MemoryTrace[];
  onNavigate?: (trace: MemoryTrace) => void;
  className?: string;
}

export function MemoryTraceText({
  text,
  traces,
  onNavigate,
  className,
}: MemoryTraceTextProps) {
  const segments = useMemoryTraces(text, traces);
  const [isContainerHovered, setIsContainerHovered] = useState(false);
  const [activeTraceId, setActiveTraceId] = useState<string | null>(null);

  const hasTraces = segments.some((s) => s.trace);

  if (!hasTraces) {
    return <span className={className}>{text}</span>;
  }

  return (
    <span
      className={cn('relative', className)}
      onMouseEnter={() => setIsContainerHovered(true)}
      onMouseLeave={() => {
        setIsContainerHovered(false);
        setActiveTraceId(null);
      }}
    >
      {segments.map((segment, i) => {
        if (!segment.trace) {
          return <span key={i}>{segment.text}</span>;
        }

        const isActive = activeTraceId === segment.trace.id;

        return (
          <span
            key={`${segment.trace.id}-${i}`}
            className="relative inline"
            onMouseEnter={() => setActiveTraceId(segment.trace!.id)}
            onMouseLeave={() => setActiveTraceId(null)}
          >
            <motion.span
              className={cn(
                'cursor-pointer transition-colors',
                'border-b border-dotted border-current',
              )}
              animate={{
                opacity: isActive ? 1 : isContainerHovered ? 0.4 : 0,
                borderBottomWidth: isActive || isContainerHovered ? 1 : 0,
              }}
              transition={{ duration: isActive ? 0.15 : 0.3 }}
              style={{
                borderBottomStyle: 'dotted',
                borderBottomColor: 'currentColor',
              }}
            >
              {segment.text}
            </motion.span>

            <AnimatePresence>
              {isActive && (
                <MemoryTraceTooltip
                  trace={segment.trace}
                  onNavigate={onNavigate}
                />
              )}
            </AnimatePresence>
          </span>
        );
      })}
    </span>
  );
}
```

**Step 2: Commit**

```bash
cd /Users/behroozshahabedin/Documents/builds/collabute-desktop
git add src/renderer/components/memory/memory-trace-text.tsx
git commit -m "feat: add MemoryTraceText component with ghost underlines"
```

---

## Task 9: Create MemoryPopover Component

**Files:**
- Create: `collabute-desktop/src/renderer/components/memory/memory-popover.tsx`

**Step 1: Create the popover**

```typescript
import { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Brain, X, ArrowUp, ArrowDown, Minus } from '@phosphor-icons/react';
import { useOrgMemory } from '../../hooks';
import { cn } from '../../lib/utils';

const TREND_ICONS = {
  up: ArrowUp,
  down: ArrowDown,
  stable: Minus,
} as const;

export function MemoryPopover() {
  const [isOpen, setIsOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { data: memory, isLoading } = useOrgMemory();

  // Close on click outside
  useEffect(() => {
    if (!isOpen) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [isOpen]);

  const hasMemory = memory && memory.health.totalNodes > 0;

  return (
    <div ref={ref} className="relative">
      {/* Brain icon with breathing glow */}
      <button
        onClick={() => setIsOpen((prev) => !prev)}
        className={cn(
          'relative flex items-center justify-center w-8 h-8 rounded-md',
          'text-neutral-500 hover:text-neutral-300 hover:bg-neutral-800/50',
          'transition-colors no-drag',
        )}
      >
        <motion.div
          animate={
            hasMemory
              ? { opacity: [0.4, 0.7, 0.4] }
              : { opacity: 0.4 }
          }
          transition={
            hasMemory
              ? { duration: 4, repeat: Infinity, ease: 'easeInOut' }
              : undefined
          }
        >
          <Brain size={16} weight="duotone" />
        </motion.div>
      </button>

      {/* Popover */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0, y: -8, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 300, damping: 24 }}
            className={cn(
              'absolute top-full right-0 mt-1 z-50',
              'w-[320px] bg-neutral-900 border border-neutral-800 rounded-lg shadow-xl',
              'overflow-hidden',
            )}
          >
            {/* Header */}
            <div className="flex items-center justify-between px-3 py-2 border-b border-neutral-800">
              <span className="text-[12px] font-medium text-neutral-300">
                Org Memory
              </span>
              <button
                onClick={() => setIsOpen(false)}
                className="text-neutral-500 hover:text-neutral-300 transition-colors"
              >
                <X size={12} />
              </button>
            </div>

            {isLoading ? (
              <PopoverSkeleton />
            ) : !hasMemory ? (
              <EmptyState />
            ) : (
              <PopoverContent memory={memory} />
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function PopoverContent({ memory }: { memory: NonNullable<ReturnType<typeof useOrgMemory>['data']> }) {
  const { terminology, activeTopics, health, lastUpdated } = memory;
  const maxTags = 8;
  const visibleTags = terminology.slice(0, maxTags);
  const remaining = terminology.length - maxTags;

  const longTermPct = health.totalNodes > 0
    ? (health.longTerm / health.totalNodes) * 100
    : 0;

  const timeAgo = lastUpdated ? formatTimeAgo(lastUpdated) : 'never';

  return (
    <div className="divide-y divide-neutral-800">
      {/* Terminology */}
      {visibleTags.length > 0 && (
        <div className="px-3 py-2.5">
          <p className="text-[10px] uppercase tracking-wider text-neutral-500 mb-1.5">
            Terminology
          </p>
          <div className="flex flex-wrap gap-1">
            {visibleTags.map((tag, i) => (
              <motion.span
                key={tag}
                initial={{ opacity: 0, scale: 0.8 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ delay: i * 0.03 }}
                className="px-1.5 py-0.5 text-[11px] text-neutral-400 bg-neutral-800 rounded"
              >
                {tag}
              </motion.span>
            ))}
            {remaining > 0 && (
              <span className="px-1.5 py-0.5 text-[11px] text-neutral-600">
                +{remaining}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Active Topics */}
      {activeTopics.length > 0 && (
        <div className="px-3 py-2.5">
          <p className="text-[10px] uppercase tracking-wider text-neutral-500 mb-1.5">
            Active Topics
          </p>
          <div className="space-y-1">
            {activeTopics.slice(0, 5).map((topic) => {
              const TrendIcon = TREND_ICONS[topic.trend];
              return (
                <div
                  key={topic.name}
                  className="flex items-center justify-between text-[11px]"
                >
                  <span className="text-neutral-400 truncate mr-2">
                    {topic.name}
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    {topic.mentions > 0 && (
                      <span className="text-neutral-600">{topic.mentions}</span>
                    )}
                    <TrendIcon
                      size={10}
                      className={cn(
                        topic.trend === 'up' && 'text-green-500',
                        topic.trend === 'down' && 'text-red-500',
                        topic.trend === 'stable' && 'text-neutral-600',
                      )}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Memory Health */}
      <div className="px-3 py-2.5">
        <p className="text-[10px] uppercase tracking-wider text-neutral-500 mb-1.5">
          Memory Health
        </p>
        <div className="flex items-center gap-2">
          <div className="flex-1 h-1.5 bg-neutral-800 rounded-full overflow-hidden">
            <motion.div
              initial={{ width: 0 }}
              animate={{ width: `${longTermPct}%` }}
              transition={{ duration: 0.6, ease: 'easeOut' }}
              className="h-full bg-blue-500/60 rounded-full"
            />
          </div>
          <span className="text-[11px] text-neutral-500 shrink-0">
            {health.totalNodes}
          </span>
        </div>
        <div className="flex gap-3 mt-1">
          <span className="text-[10px] text-neutral-600">
            Long-term: {health.longTerm}
          </span>
          <span className="text-[10px] text-neutral-600">
            Short: {health.shortTerm}
          </span>
        </div>
      </div>

      {/* Footer */}
      <div className="px-3 py-2">
        <span className="text-[10px] text-neutral-600">
          Last learned: {timeAgo}
        </span>
      </div>
    </div>
  );
}

function PopoverSkeleton() {
  return (
    <div className="p-3 space-y-3">
      {[1, 2, 3].map((i) => (
        <div key={i} className="space-y-1.5">
          <div className="h-2 w-16 bg-neutral-800 rounded animate-pulse" />
          <div className="h-3 w-full bg-neutral-800 rounded animate-pulse" />
        </div>
      ))}
    </div>
  );
}

function EmptyState() {
  return (
    <div className="px-3 py-6 text-center">
      <Brain size={24} className="text-neutral-700 mx-auto mb-2" />
      <p className="text-[12px] text-neutral-500">
        Memory builds as you use Collabute
      </p>
      <p className="text-[10px] text-neutral-600 mt-1">
        Meetings, decisions, and feedback train the system
      </p>
    </div>
  );
}

function formatTimeAgo(dateStr: string): string {
  try {
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMin = Math.floor(diffMs / 60000);

    if (diffMin < 1) return 'just now';
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    const diffDays = Math.floor(diffHr / 24);
    return `${diffDays}d ago`;
  } catch {
    return 'unknown';
  }
}
```

**Step 2: Commit**

```bash
cd /Users/behroozshahabedin/Documents/builds/collabute-desktop
git add src/renderer/components/memory/memory-popover.tsx
git commit -m "feat: add MemoryPopover with org summary and breathing glow"
```

---

## Task 10: Create ConnectionPill Component

**Files:**
- Create: `collabute-desktop/src/renderer/components/memory/connection-pill.tsx`

**Step 1: Create the pill**

```typescript
import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { VideoCamera, Scales } from '@phosphor-icons/react';
import type { MeetingConnection } from '../../../shared/types';
import { cn } from '../../lib/utils';

const TYPE_ICONS = {
  meeting: VideoCamera,
  decision: Scales,
} as const;

interface ConnectionPillProps {
  connections: MeetingConnection[];
  onNavigate?: (id: string, type: string) => void;
}

export function ConnectionPill({ connections, onNavigate }: ConnectionPillProps) {
  const [isExpanded, setIsExpanded] = useState(false);

  if (!connections.length) return null;

  return (
    <motion.div
      layout
      onMouseEnter={() => setIsExpanded(true)}
      onMouseLeave={() => setIsExpanded(false)}
      className={cn(
        'inline-flex flex-col rounded-lg border border-neutral-800',
        'bg-neutral-900/50 overflow-hidden transition-colors',
        isExpanded && 'bg-neutral-900',
      )}
    >
      {/* Collapsed pill */}
      <div className="flex items-center gap-1.5 px-2.5 py-1.5 cursor-default">
        <motion.span
          animate={{ opacity: [0.3, 0.8, 0.3] }}
          transition={{ duration: 3, repeat: Infinity }}
          className="w-1.5 h-1.5 rounded-full bg-blue-500"
        />
        <span className="text-[11px] text-neutral-500">
          {connections.length} connection{connections.length !== 1 ? 's' : ''}
        </span>
      </div>

      {/* Expanded list */}
      <AnimatePresence>
        {isExpanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 300, damping: 28 }}
            className="overflow-hidden"
          >
            <div className="px-2.5 pb-2 space-y-0.5">
              {connections.map((conn, i) => {
                const Icon = TYPE_ICONS[conn.type] ?? VideoCamera;
                const date = conn.date
                  ? new Date(conn.date).toLocaleDateString('en-US', {
                      month: 'short',
                      day: 'numeric',
                    })
                  : '';

                return (
                  <motion.button
                    key={conn.id}
                    initial={{ opacity: 0, y: -4 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: i * 0.05 }}
                    onClick={() => onNavigate?.(conn.id, conn.type)}
                    className={cn(
                      'flex items-center gap-2 w-full rounded-md px-1.5 py-1',
                      'hover:bg-neutral-800 transition-colors text-left',
                    )}
                  >
                    <Icon
                      size={12}
                      weight="bold"
                      className="text-neutral-500 shrink-0"
                    />
                    <span className="text-[11px] text-neutral-400 truncate flex-1">
                      {conn.title}
                    </span>
                    {date && (
                      <span className="text-[10px] text-neutral-600 shrink-0">
                        {date}
                      </span>
                    )}
                  </motion.button>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
```

**Step 2: Create barrel export**

Create `collabute-desktop/src/renderer/components/memory/index.ts`:

```typescript
export { MemoryTraceText } from './memory-trace-text';
export { MemoryTraceTooltip } from './memory-trace-tooltip';
export { MemoryPopover } from './memory-popover';
export { ConnectionPill } from './connection-pill';
export { useMemoryTraces } from './use-memory-traces';
```

**Step 3: Commit**

```bash
cd /Users/behroozshahabedin/Documents/builds/collabute-desktop
git add src/renderer/components/memory/
git commit -m "feat: add ConnectionPill with expand animation and staggered items"
```

---

## Task 11: Wire MemoryPopover into TopBar

**Files:**
- Modify: `collabute-desktop/src/renderer/components/layout/top-bar.tsx`

**Step 1: Add MemoryPopover to the right section**

Import `MemoryPopover` and place it before the inbox button in the right section of the TopBar:

```typescript
import { MemoryPopover } from '../memory';
```

In the right section of the JSX (the flex container with the inbox and new button), add `<MemoryPopover />` before the inbox `<InboxDropdown>`:

```tsx
{/* Right section */}
<div className="flex items-center gap-1">
  <MemoryPopover />
  {/* existing InboxDropdown */}
  {/* existing New button */}
</div>
```

**Step 2: Verify it renders**

Run: `cd /Users/behroozshahabedin/Documents/builds/collabute-desktop && bunx tsc --noEmit`
Expected: PASS

**Step 3: Commit**

```bash
cd /Users/behroozshahabedin/Documents/builds/collabute-desktop
git add src/renderer/components/layout/top-bar.tsx
git commit -m "feat: add MemoryPopover to TopBar"
```

---

## Task 12: Wire MemoryTraceText into Chat Messages

**Files:**
- Modify: `collabute-desktop/src/renderer/components/chat/message.tsx`
- Modify: `collabute-desktop/src/renderer/components/chat/types.ts`

**Step 1: Add traces to ChatMessage type**

In `src/renderer/components/chat/types.ts`, add to the `ChatMessage` interface:

```typescript
import type { MemoryTrace } from '../../../shared/types';

export interface ChatMessage {
  // ... existing fields
  traces?: MemoryTrace[];
}
```

**Step 2: Pass traces to MessageResponse**

In `src/renderer/components/chat/message.tsx`, modify `ChatMessage` component to pass traces to the response renderer.

Add traces support to `MessageResponseProps`:

```typescript
interface MessageResponseProps {
  children: string;
  className?: string;
  isStreaming?: boolean;
  traces?: MemoryTrace[];
  onTraceNavigate?: (trace: MemoryTrace) => void;
}
```

In `MessageResponse`, when `traces` is provided and not empty, wrap the rendered text with `MemoryTraceText`. Since `MessageResponse` uses Streamdown for markdown, the traces should wrap the plain text content as an additional layer.

The simplest integration: after the Streamdown output, if traces exist, render a small "Sources used" indicator below the message that shows trace metadata on hover.

Alternatively, for full inline ghost traces, add a post-processing step after Streamdown renders that matches trace phrases in the DOM. This is more complex — start with the simpler approach.

**Simple approach** — add a trace footer to assistant messages:

```tsx
{message.role === 'assistant' && message.traces && message.traces.length > 0 && (
  <MemoryTraceText
    text=""
    traces={message.traces}
    onNavigate={onTraceNavigate}
  />
)}
```

For the initial version, show traces as small source pills below the message rather than inline ghost text (inline requires Streamdown integration which is a larger lift). The ghost text pattern can be layered on later.

**Step 3: Commit**

```bash
cd /Users/behroozshahabedin/Documents/builds/collabute-desktop
git add src/renderer/components/chat/
git commit -m "feat: wire memory traces into chat messages"
```

---

## Task 13: Wire ConnectionPill into Meeting Detail

**Files:**
- Modify: `collabute-desktop/src/renderer/components/meetings/meeting-detail-minimal.tsx`

**Step 1: Import and add ConnectionPill**

```typescript
import { ConnectionPill } from '../memory';
import { useMeetingConnections } from '../../hooks';
```

Inside the component, after the summary section, add:

```tsx
const { data: connections = [] } = useMeetingConnections(meetingId);

{/* After the summary ReactMarkdown block */}
{connections.length > 0 && (
  <div className="mt-3">
    <ConnectionPill
      connections={connections}
      onNavigate={(id, type) => {
        if (type === 'meeting') {
          // Navigate to meeting — use existing navigation pattern
        }
      }}
    />
  </div>
)}
```

**Step 2: Commit**

```bash
cd /Users/behroozshahabedin/Documents/builds/collabute-desktop
git add src/renderer/components/meetings/meeting-detail-minimal.tsx
git commit -m "feat: add ConnectionPill to meeting detail view"
```

---

## Task 14: Wire MemoryTraceText into Suggestion Cards

**Files:**
- Modify: `collabute-desktop/src/renderer/components/tasks/suggestion-card.tsx`

**Step 1: Add traces to suggestion rendering**

If the suggestion has source context (the quoted meeting text), wrap it with `MemoryTraceText` to highlight any decision/topic references:

```typescript
import { MemoryTraceText } from '../memory';
```

In the expanded section where source context is rendered, wrap with `MemoryTraceText` if traces are available from the suggestion data.

For the initial version, this is a forward-compatible change — the component accepts traces but they'll only render when the gateway starts providing them on suggestion responses.

**Step 2: Commit**

```bash
cd /Users/behroozshahabedin/Documents/builds/collabute-desktop
git add src/renderer/components/tasks/suggestion-card.tsx
git commit -m "feat: prepare suggestion card for memory trace rendering"
```

---

## Task 15: Final Verification

**Step 1: Type-check gateway**

Run: `cd /Users/behroozshahabedin/Documents/builds/collabute-gateway && bunx tsc --noEmit`
Expected: PASS

**Step 2: Type-check desktop**

Run: `cd /Users/behroozshahabedin/Documents/builds/collabute-desktop && bunx tsc --noEmit`
Expected: PASS

**Step 3: Review all changes**

Run: `cd /Users/behroozshahabedin/Documents/builds/collabute-desktop && git diff --stat`
Run: `cd /Users/behroozshahabedin/Documents/builds/collabute-gateway && git diff --stat`

Verify no unintended changes.
