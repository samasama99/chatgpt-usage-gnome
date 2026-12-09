// SPDX-License-Identifier: GPL-2.0-or-later

import type {FetchErrorKind} from './api.js';
import type {UsageSnapshot} from './model.js';
import type {ProviderId} from './settings-model.js';

export const IDLE_INTERVAL_SECONDS = 60;
export const ACTIVITY_INTERVALS_SECONDS = [8, 13, 21, 34, 55] as const;
export const POPUP_STALE_AFTER_SECONDS = 15;
export const MAX_BACKOFF_SECONDS = 300;
export const RATE_LIMIT_BASE_BACKOFF_SECONDS = 120;
export const MAX_RATE_LIMIT_BACKOFF_SECONDS = 900;
const MIN_RESET_WAKE_SECONDS = 5;

export interface PollingProfile {
    readonly idleSeconds: number;
    readonly activityIntervalsSeconds: readonly number[];
    readonly popupStaleAfterSeconds: number;
}

const DEFAULT_PROFILE: PollingProfile = {
    idleSeconds: IDLE_INTERVAL_SECONDS,
    activityIntervalsSeconds: ACTIVITY_INTERVALS_SECONDS,
    popupStaleAfterSeconds: POPUP_STALE_AFTER_SECONDS,
};

const PROVIDER_PROFILES: Readonly<Record<ProviderId, PollingProfile>> = {
    chatgpt: DEFAULT_PROFILE,
    // Anthropic's OAuth usage endpoint enforces strict rate limits, so poll
    // much more gently than ChatGPT to avoid tripping HTTP 429.
    claude: {
        idleSeconds: 300,
        activityIntervalsSeconds: [120, 180, 240],
        popupStaleAfterSeconds: 120,
    },
    gemini: {
        idleSeconds: 180,
        activityIntervalsSeconds: [60, 120],
        popupStaleAfterSeconds: 60,
    },
};

export function pollingProfileFor(provider: ProviderId): PollingProfile {
    return PROVIDER_PROFILES[provider];
}

export interface SuccessSchedule {
    readonly delaySeconds: number;
    readonly nextActivityIndex: number | null;
}

function secondsUntilNextReset(snapshot: UsageSnapshot, nowMs: number): number | null {
    const resets = [snapshot.fiveHour?.resetAtMs, snapshot.weekly?.resetAtMs]
        .filter((value): value is number => typeof value === 'number' && value > nowMs)
        .map(value => Math.max(MIN_RESET_WAKE_SECONDS, Math.ceil((value - nowMs) / 1000)));

    return resets.length === 0 ? null : Math.min(...resets);
}

export function nextSuccessSchedule(
    nowMs: number,
    activityIndex: number | null,
    snapshot: UsageSnapshot,
    profile: PollingProfile = DEFAULT_PROFILE,
): SuccessSchedule {
    let baseDelay = profile.idleSeconds;
    let nextActivityIndex: number | null = null;

    if (activityIndex !== null && profile.activityIntervalsSeconds.length > 0) {
        const safeIndex = Math.max(0, Math.min(activityIndex, profile.activityIntervalsSeconds.length - 1));
        baseDelay = profile.activityIntervalsSeconds[safeIndex] ?? profile.idleSeconds;
        nextActivityIndex = safeIndex + 1 < profile.activityIntervalsSeconds.length ? safeIndex + 1 : null;
    }

    const untilReset = secondsUntilNextReset(snapshot, nowMs);
    return {
        delaySeconds: untilReset === null ? baseDelay : Math.min(baseDelay, untilReset),
        nextActivityIndex,
    };
}

export function failureBackoffSeconds(consecutiveFailures: number): number {
    const failures = Math.max(1, consecutiveFailures);
    return Math.min(MAX_BACKOFF_SECONDS, IDLE_INTERVAL_SECONDS * 2 ** (failures - 1));
}

export function rateLimitBackoffSeconds(consecutiveFailures: number): number {
    const failures = Math.max(1, consecutiveFailures);
    return Math.min(MAX_RATE_LIMIT_BACKOFF_SECONDS, RATE_LIMIT_BASE_BACKOFF_SECONDS * 2 ** (failures - 1));
}

/**
 * Compute the delay before retrying after a failure. Never honors a zero or
 * tiny `Retry-After` (which some endpoints return on HTTP 429) below our own
 * exponential backoff, preventing rapid retry loops.
 */
export function nextFailureDelaySeconds(
    kind: FetchErrorKind,
    retryAfterSeconds: number | null,
    consecutiveFailures: number,
): number {
    const backoff = kind === 'rate-limit'
        ? rateLimitBackoffSeconds(consecutiveFailures)
        : failureBackoffSeconds(consecutiveFailures);

    if (retryAfterSeconds !== null && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0)
        return Math.max(backoff, Math.ceil(retryAfterSeconds));

    return backoff;
}

export function isStale(lastSuccessMs: number | null, maxAgeSeconds: number, nowMs = Date.now()): boolean {
    if (lastSuccessMs === null)
        return true;
    return nowMs - lastSuccessMs >= maxAgeSeconds * 1000;
}
