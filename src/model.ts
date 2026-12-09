// SPDX-License-Identifier: GPL-2.0-or-later

export interface UsageWindow {
    readonly usedPercent: number;
    readonly remainingPercent: number;
    readonly resetAtMs: number | null;
    readonly windowSeconds: number | null;
    readonly label?: string;
    readonly shortLabel?: string;
}

/** Paid usage beyond the plan (Claude "extra usage"). Amounts are in minor units, e.g. cents. */
export interface ExtraUsage {
    readonly usedMinor: number | null;
    readonly limitMinor: number | null;
    readonly currency: string;
    readonly resetsAtMs: number | null;
}

export interface UsageSnapshot {
    readonly fiveHour: UsageWindow | null;
    readonly weekly: UsageWindow | null;
    readonly plan: string | null;
    readonly resetCreditsAvailable: number | null;
    readonly planActiveUntilMs: number | null;
    readonly willRenew: boolean | null;
    readonly extraUsage: ExtraUsage | null;
    readonly fetchedAtMs: number;
}

interface ParsedWindow extends UsageWindow {
    readonly sourceKey: string;
}

const WEEKLY_THRESHOLD_SECONDS = 2 * 24 * 60 * 60;
const CONSUMPTION_EPSILON = 0.0001;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function clampPercent(value: number): number {
    return Math.max(0, Math.min(100, value));
}

function firstFiniteNumber(record: Record<string, unknown>, keys: readonly string[]): number | null {
    for (const key of keys) {
        const value = finiteNumber(record[key]);
        if (value !== null)
            return value;
    }
    return null;
}

function parseResetAtMs(record: Record<string, unknown>): number | null {
    const resetMs = firstFiniteNumber(record, ['reset_time_ms', 'resetAtMs']);
    if (resetMs !== null && resetMs > 0)
        return Math.trunc(resetMs);

    const resetAt = record.reset_at ?? record.resetAt;
    if (typeof resetAt === 'number' && Number.isFinite(resetAt) && resetAt > 0)
        return resetAt > 10_000_000_000 ? Math.trunc(resetAt) : Math.trunc(resetAt * 1000);

    if (typeof resetAt === 'string') {
        const parsed = Date.parse(resetAt);
        if (Number.isFinite(parsed))
            return parsed;
    }

    return null;
}

function parseWindow(sourceKey: string, value: unknown): ParsedWindow | null {
    if (!isRecord(value))
        return null;

    const used = firstFiniteNumber(value, ['used_percent', 'usedPercent']);
    const left = firstFiniteNumber(value, ['percent_left', 'remaining_percent', 'remainingPercent']);
    if (used === null && left === null)
        return null;

    const usedPercent = clampPercent(used ?? (100 - (left ?? 0)));
    const remainingPercent = clampPercent(left ?? (100 - usedPercent));
    const windowSeconds = firstFiniteNumber(value, ['limit_window_seconds', 'window_seconds', 'windowSeconds']);

    return {
        sourceKey,
        usedPercent,
        remainingPercent,
        resetAtMs: parseResetAtMs(value),
        windowSeconds: windowSeconds === null ? null : Math.max(0, Math.trunc(windowSeconds)),
    };
}

function classifyWindow(window: ParsedWindow): 'fiveHour' | 'weekly' | null {
    const key = window.sourceKey.toLowerCase();

    if (key.includes('weekly') || key.includes('week'))
        return 'weekly';
    if (key.includes('five') || key.includes('5h') ||
        key.includes('primary_window') && window.windowSeconds !== null && window.windowSeconds < WEEKLY_THRESHOLD_SECONDS)
        return 'fiveHour';

    if (window.windowSeconds !== null)
        return window.windowSeconds >= WEEKLY_THRESHOLD_SECONDS ? 'weekly' : 'fiveHour';

    if (key.includes('primary'))
        return 'fiveHour';
    if (key.includes('secondary'))
        return 'weekly';
    return null;
}

function collectWindows(rateLimit: Record<string, unknown>): readonly ParsedWindow[] {
    const windows: ParsedWindow[] = [];
    for (const [key, value] of Object.entries(rateLimit)) {
        const parsed = parseWindow(key, value);
        if (parsed)
            windows.push(parsed);
    }
    return windows;
}

export function parseUsageResponse(value: unknown, fetchedAtMs = Date.now()): UsageSnapshot {
    if (!isRecord(value))
        throw new Error('Usage response is not a JSON object.');

    const rateLimitValue = value.rate_limit ?? value.rate_limits;
    if (!isRecord(rateLimitValue))
        throw new Error('Usage response has no rate-limit object.');

    let fiveHour: UsageWindow | null = null;
    let weekly: UsageWindow | null = null;

    for (const window of collectWindows(rateLimitValue)) {
        const kind = classifyWindow(window);
        if (kind === 'fiveHour' && fiveHour === null)
            fiveHour = window;
        else if (kind === 'weekly' && weekly === null)
            weekly = window;
    }

    if (fiveHour === null && weekly === null)
        throw new Error('Usage response contains no usable rate-limit window.');

    const planValue = value.plan_type ?? value.plan;
    const plan = typeof planValue === 'string' && planValue.trim() ? planValue.trim() : null;

    const resetCreditsValue = value.rate_limit_reset_credits;
    const resetCreditsAvailable = isRecord(resetCreditsValue)
        ? finiteNumber(resetCreditsValue.available_count)
        : null;

    return {
        fiveHour,
        weekly,
        plan,
        resetCreditsAvailable: resetCreditsAvailable === null
            ? null
            : Math.max(0, Math.trunc(resetCreditsAvailable)),
        planActiveUntilMs: null,
        willRenew: null,
        extraUsage: null,
        fetchedAtMs,
    };
}

const CLAUDE_FIVE_HOUR_SECONDS = 5 * 60 * 60;
const CLAUDE_WEEKLY_SECONDS = 7 * 24 * 60 * 60;

function parseClaudeWindow(value: unknown, windowSeconds: number): UsageWindow | null {
    if (!isRecord(value))
        return null;

    const utilization = firstFiniteNumber(value, ['utilization', 'used_percent']);
    if (utilization === null)
        return null;

    const usedPercent = clampPercent(utilization);
    let resetAtMs: number | null = null;
    const resetsAt = value.resets_at ?? value.resetsAt;
    if (typeof resetsAt === 'string') {
        const parsed = Date.parse(resetsAt);
        resetAtMs = Number.isFinite(parsed) ? parsed : null;
    } else if (typeof resetsAt === 'number' && Number.isFinite(resetsAt) && resetsAt > 0) {
        resetAtMs = resetsAt > 10_000_000_000 ? Math.trunc(resetsAt) : Math.trunc(resetsAt * 1000);
    }

    return {
        usedPercent,
        remainingPercent: clampPercent(100 - usedPercent),
        resetAtMs,
        windowSeconds,
    };
}

function nonNegativeMinor(value: unknown): number | null {
    const number = finiteNumber(value);
    return number === null ? null : Math.max(0, Math.trunc(number));
}

/**
 * Claude's `extra_usage` object: `{is_enabled, monthly_limit, used_credits,
 * currency}` in minor units. A monthly `spend` row in `limits` carries the
 * date the extra-usage allowance resets.
 */
function parseClaudeExtraUsage(value: Record<string, unknown>): ExtraUsage | null {
    const extra = value.extra_usage;
    if (!isRecord(extra) || extra.is_enabled !== true)
        return null;

    const usedMinor = nonNegativeMinor(extra.used_credits);
    const limitMinor = nonNegativeMinor(extra.monthly_limit);
    if (usedMinor === null && limitMinor === null)
        return null;

    const currencyValue = extra.currency;
    const currency = typeof currencyValue === 'string' && /^[A-Za-z]{3}$/.test(currencyValue.trim())
        ? currencyValue.trim().toUpperCase()
        : 'USD';

    let resetsAtMs: number | null = null;
    if (Array.isArray(value.limits)) {
        for (const limit of value.limits) {
            if (!isRecord(limit) || limit.kind !== 'spend' || typeof limit.resets_at !== 'string')
                continue;
            const parsed = Date.parse(limit.resets_at);
            if (Number.isFinite(parsed) && (limit.group === 'monthly' || resetsAtMs === null))
                resetsAtMs = parsed;
        }
    }

    return {usedMinor, limitMinor, currency, resetsAtMs};
}

/**
 * Parse the Claude subscription usage response
 * (`five_hour` / `seven_day` objects with `utilization` in percent and an
 * ISO-8601 `resets_at`).
 */
export function parseClaudeUsageResponse(
    value: unknown,
    plan: string | null = null,
    fetchedAtMs = Date.now(),
): UsageSnapshot {
    if (!isRecord(value))
        throw new Error('Usage response is not a JSON object.');

    const fiveHour = parseClaudeWindow(value.five_hour, CLAUDE_FIVE_HOUR_SECONDS);
    const weekly = parseClaudeWindow(value.seven_day, CLAUDE_WEEKLY_SECONDS);

    if (fiveHour === null && weekly === null)
        throw new Error('Usage response contains no usable rate-limit window.');

    return {
        fiveHour,
        weekly,
        plan: plan !== null && plan.trim() ? plan.trim() : null,
        resetCreditsAvailable: null,
        planActiveUntilMs: null,
        willRenew: null,
        extraUsage: parseClaudeExtraUsage(value),
        fetchedAtMs,
    };
}

const AGY_FIVE_HOUR_SECONDS = 5 * 60 * 60;
const AGY_WEEKLY_SECONDS = 7 * 24 * 60 * 60;

function parseAgyResetTime(value: unknown): number | null {
    if (typeof value === 'string' && value.trim()) {
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) ? parsed : null;
    }
    if (typeof value === 'number' && Number.isFinite(value) && value > 0)
        return value > 10_000_000_000 ? Math.trunc(value) : Math.trunc(value * 1000);
    return null;
}

function parseAgyBucket(entry: Record<string, unknown>, windowSeconds: number): UsageWindow | null {
    const fraction = finiteNumber(entry.remaining_fraction ?? entry.remainingFraction);
    if (fraction === null)
        return null;

    const remainingPercent = clampPercent(fraction * 100);
    const usedPercent = clampPercent(100 - remainingPercent);
    return {
        usedPercent,
        remainingPercent,
        resetAtMs: parseAgyResetTime(entry.reset_time ?? entry.resetTime),
        windowSeconds,
    };
}

function classifyAgyBucket(entry: Record<string, unknown>): 'fiveHour' | 'weekly' | null {
    const window = typeof entry.window === 'string' ? entry.window.toLowerCase() : '';
    const id = typeof entry.id === 'string' ? entry.id.toLowerCase() : '';
    const name = typeof entry.name === 'string' ? entry.name.toLowerCase() : '';

    if (window === '5h' || window.includes('five') || id.includes('5h') || name.includes('five hour'))
        return 'fiveHour';
    if (window === 'weekly' || window.includes('week') || id.includes('weekly') || name.includes('weekly'))
        return 'weekly';
    return null;
}

function findGeminiGroup(groups: readonly unknown[]): Record<string, unknown> | null {
    let firstValid: Record<string, unknown> | null = null;
    for (const candidate of groups) {
        if (!isRecord(candidate) || !Array.isArray(candidate.buckets))
            continue;
        if (firstValid === null)
            firstValid = candidate;
        const name = typeof candidate.name === 'string' ? candidate.name.toLowerCase() : '';
        if (name.includes('gemini'))
            return candidate;
        const hasGeminiBucket = candidate.buckets.some(
            bucket => isRecord(bucket) && typeof bucket.id === 'string' && bucket.id.toLowerCase().includes('gemini'),
        );
        if (hasGeminiBucket)
            return candidate;
    }
    return firstValid;
}

/**
 * Parse `agy usage --json` output for the Gemini Models quota group
 * (`5h` and `weekly` buckets with `remaining_fraction` and ISO `reset_time`).
 */
export function parseGeminiUsageResponse(
    value: unknown,
    plan: string | null = null,
    fetchedAtMs = Date.now(),
): UsageSnapshot {
    if (!isRecord(value))
        throw new Error('Usage response is not a JSON object.');

    const command = isRecord(value.command) ? value.command : null;
    const data = isRecord(command?.data)
        ? command.data
        : isRecord(value.data)
            ? value.data
            : value;
    const rawGroups = data.groups;
    if (!Array.isArray(rawGroups))
        throw new Error('Usage response has no quota groups.');

    const group = findGeminiGroup(rawGroups);
    if (group === null || !Array.isArray(group.buckets))
        throw new Error('Usage response contains no Gemini quota group.');

    let fiveHour: UsageWindow | null = null;
    let weekly: UsageWindow | null = null;

    for (const entry of group.buckets) {
        if (!isRecord(entry))
            continue;
        const kind = classifyAgyBucket(entry);
        if (kind === 'fiveHour' && fiveHour === null)
            fiveHour = parseAgyBucket(entry, AGY_FIVE_HOUR_SECONDS);
        else if (kind === 'weekly' && weekly === null)
            weekly = parseAgyBucket(entry, AGY_WEEKLY_SECONDS);
    }

    if (fiveHour === null && weekly === null)
        throw new Error('Usage response contains no usable Gemini quota window.');

    return {
        fiveHour,
        weekly,
        plan: plan !== null && plan.trim() ? plan.trim() : null,
        resetCreditsAvailable: null,
        planActiveUntilMs: null,
        willRenew: null,
        extraUsage: null,
        fetchedAtMs,
    };
}

function windowShowsConsumption(previous: UsageWindow | null, next: UsageWindow | null): boolean {
    if (previous === null || next === null)
        return false;
    return next.usedPercent > previous.usedPercent + CONSUMPTION_EPSILON;
}

export function detectedConsumption(previous: UsageSnapshot | null, next: UsageSnapshot): boolean {
    if (previous === null)
        return false;
    return windowShowsConsumption(previous.fiveHour, next.fiveHour) ||
        windowShowsConsumption(previous.weekly, next.weekly);
}

export function progressScale(remainingPercent: number): number {
    if (!Number.isFinite(remainingPercent))
        return 0;
    return Math.max(0, Math.min(1, remainingPercent / 100));
}

export function formatPanel(
    snapshot: UsageSnapshot | null,
    prefix: string | null = null,
    defaultLabels: readonly [string, string] = ['5h', 'W'],
): string {
    const lead = prefix === null ? '' : `${prefix} `;
    if (snapshot === null)
        return `${lead}${defaultLabels[0]} -- · ${defaultLabels[1]} --`;

    const primaryLabel = snapshot.fiveHour?.shortLabel ?? defaultLabels[0];
    const secondaryLabel = snapshot.weekly?.shortLabel ?? defaultLabels[1];
    const five = snapshot.fiveHour === null ? '--' : `${Math.round(snapshot.fiveHour.remainingPercent)}%`;
    const weekly = snapshot.weekly === null ? '--' : `${Math.round(snapshot.weekly.remainingPercent)}%`;

    if (snapshot.fiveHour === null && snapshot.weekly !== null)
        return `${lead}${secondaryLabel} ${weekly}`;
    if (snapshot.weekly === null && snapshot.fiveHour !== null)
        return `${lead}${primaryLabel} ${five}`;
    return `${lead}${primaryLabel} ${five} · ${secondaryLabel} ${weekly}`;
}

/** Format a minor-unit amount (cents for USD) as currency, e.g. `$271.40`. */
export function formatMoney(minor: number, currency: string): string {
    const major = minor / 100;
    try {
        return new Intl.NumberFormat(undefined, {style: 'currency', currency}).format(major);
    } catch {
        return `${major.toFixed(2)} ${currency}`;
    }
}

/** `Extra usage · $271.40 / $500.00`, or `Extra usage · $12.00 used` with no limit. */
export function formatExtraUsage(extra: ExtraUsage | null): string {
    if (extra === null)
        return '';
    const used = formatMoney(extra.usedMinor ?? 0, extra.currency);
    return extra.limitMinor === null
        ? `Extra usage · ${used} used`
        : `Extra usage · ${used} / ${formatMoney(extra.limitMinor, extra.currency)}`;
}

export function formatReset(resetAtMs: number | null, nowMs = Date.now()): string {
    if (resetAtMs === null)
        return 'Reset time unavailable';

    const deltaMs = resetAtMs - nowMs;
    if (deltaMs <= 0)
        return 'Resetting now';

    const totalMinutes = Math.ceil(deltaMs / 60_000);
    const days = Math.floor(totalMinutes / (24 * 60));
    const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
    const minutes = totalMinutes % 60;

    if (days > 0)
        return `Resets in ${days}d ${hours}h`;
    if (hours > 0)
        return `Resets in ${hours}h ${minutes}m`;
    return `Resets in ${minutes}m`;
}

export function formatAge(timestampMs: number | null, nowMs = Date.now()): string {
    if (timestampMs === null)
        return 'Not updated yet';

    const seconds = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
    if (seconds < 10)
        return 'Updated just now';
    if (seconds < 60)
        return `Updated ${seconds}s ago`;

    const minutes = Math.floor(seconds / 60);
    if (minutes < 60)
        return `Updated ${minutes}m ago`;

    return `Updated ${Math.floor(minutes / 60)}h ago`;
}


export function parseResetCreditsResponse(value: unknown): number | null {
    if (!isRecord(value))
        return null;

    const count = finiteNumber(value.available_count ?? value.availableCount);
    return count === null ? null : Math.max(0, Math.trunc(count));
}

export function parseSubscriptionResponse(value: unknown): {
    readonly activeUntilMs: number;
    readonly willRenew: boolean | null;
} | null {
    if (!isRecord(value))
        return null;

    const candidate = isRecord(value.data) ? value.data : value;
    const activeUntil = candidate.active_until ?? candidate.activeUntil;

    let activeUntilMs = Number.NaN;
    if (typeof activeUntil === 'string')
        activeUntilMs = Date.parse(activeUntil);
    else if (typeof activeUntil === 'number' && Number.isFinite(activeUntil))
        activeUntilMs = activeUntil > 10_000_000_000
            ? activeUntil
            : activeUntil * 1000;

    if (!Number.isFinite(activeUntilMs))
        return null;

    const renewValue = candidate.will_renew ?? candidate.willRenew;
    return {
        activeUntilMs: Math.trunc(activeUntilMs),
        willRenew: typeof renewValue === 'boolean' ? renewValue : null,
    };
}
