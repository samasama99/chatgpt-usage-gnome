import test from 'node:test';
import assert from 'node:assert/strict';

import {detectedConsumption, formatPanel, parseResetCreditsResponse, parseSubscriptionResponse, parseUsageResponse, progressScale} from '../extension/model.js';

test('parses primary and secondary windows', () => {
    const snapshot = parseUsageResponse({
        plan_type: 'plus',
        rate_limit: {
            primary_window: {used_percent: 18, reset_at: 1_800_000_000, limit_window_seconds: 18_000},
            secondary_window: {used_percent: 3, reset_at: 1_800_500_000, limit_window_seconds: 604_800},
        },
    }, 1234);

    assert.equal(snapshot.fiveHour?.remainingPercent, 82);
    assert.equal(snapshot.weekly?.remainingPercent, 97);
    assert.equal(snapshot.plan, 'plus');
    assert.equal(formatPanel(snapshot), '5h 82% · W 97%');
});

test('classifies a weekly primary window by duration', () => {
    const snapshot = parseUsageResponse({
        rate_limit: {
            primary_window: {used_percent: 12, reset_at: 1_800_500_000, limit_window_seconds: 604_800},
            secondary_window: null,
        },
    });

    assert.equal(snapshot.fiveHour, null);
    assert.equal(snapshot.weekly?.remainingPercent, 88);
    assert.equal(formatPanel(snapshot), 'W 88%');
});

test('consumption in either window is an activity signal', () => {
    const previous = parseUsageResponse({
        rate_limit: {
            primary_window: {used_percent: 10, limit_window_seconds: 18_000},
            secondary_window: {used_percent: 10, limit_window_seconds: 604_800},
        },
    });
    const weeklyOnly = parseUsageResponse({
        rate_limit: {
            primary_window: {used_percent: 10, limit_window_seconds: 18_000},
            secondary_window: {used_percent: 10.25, limit_window_seconds: 604_800},
        },
    });
    const fiveHourOnly = parseUsageResponse({
        rate_limit: {
            primary_window: {used_percent: 10.25, limit_window_seconds: 18_000},
            secondary_window: {used_percent: 10, limit_window_seconds: 604_800},
        },
    });

    assert.equal(detectedConsumption(previous, weeklyOnly), true);
    assert.equal(detectedConsumption(previous, fiveHourOnly), true);
});

test('resets and rollbacks do not count as activity', () => {
    const previous = parseUsageResponse({
        rate_limit: {
            primary_window: {used_percent: 98, limit_window_seconds: 18_000},
            secondary_window: {used_percent: 30, limit_window_seconds: 604_800},
        },
    });
    const reset = parseUsageResponse({
        rate_limit: {
            primary_window: {used_percent: 0, limit_window_seconds: 18_000},
            secondary_window: {used_percent: 29.8, limit_window_seconds: 604_800},
        },
    });

    assert.equal(detectedConsumption(previous, reset), false);
});

test('progress scale clamps cleanly at percentage boundaries', () => {
    assert.equal(progressScale(-10), 0);
    assert.equal(progressScale(0), 0);
    assert.equal(progressScale(1), 0.01);
    assert.equal(progressScale(50), 0.5);
    assert.equal(progressScale(71), 0.71);
    assert.equal(progressScale(99), 0.99);
    assert.equal(progressScale(100), 1);
    assert.equal(progressScale(120), 1);
    assert.equal(progressScale(Number.NaN), 0);
});


test('parses available reset credits when the backend exposes them', () => {
    const snapshot = parseUsageResponse({
        rate_limit: {
            primary_window: {used_percent: 20, limit_window_seconds: 18_000},
        },
        rate_limit_reset_credits: {
            available_count: 3,
        },
    });

    assert.equal(snapshot.resetCreditsAvailable, 3);
});


test('parses reset-credit detail responses', () => {
    assert.equal(parseResetCreditsResponse({available_count: 2}), 2);
    assert.equal(parseResetCreditsResponse({availableCount: 4}), 4);
    assert.equal(parseResetCreditsResponse({}), null);
});

test('parses subscription renewal metadata when available', () => {
    const renewal = parseSubscriptionResponse({
        active_until: '2026-11-14T09:30:00Z',
        will_renew: true,
    });

    assert.deepEqual(renewal, {
        activeUntilMs: Date.parse('2026-11-14T09:30:00Z'),
        willRenew: true,
    });

    assert.equal(parseSubscriptionResponse({will_renew: true}), null);
});

test('parses Claude five-hour and seven-day utilization', async () => {
    const {parseClaudeUsageResponse} = await import('../extension/model.js');
    const snapshot = parseClaudeUsageResponse({
        five_hour: {utilization: 36, resets_at: '2026-11-26T18:00:00.000Z'},
        seven_day: {utilization: 9.4, resets_at: '2026-12-01T09:00:00+00:00'},
        seven_day_opus: null,
    }, 'max', 1234);

    assert.equal(snapshot.fiveHour?.remainingPercent, 64);
    assert.equal(snapshot.fiveHour?.resetAtMs, Date.parse('2026-11-26T18:00:00.000Z'));
    assert.equal(Math.round(snapshot.weekly?.remainingPercent ?? 0), 91);
    assert.equal(snapshot.weekly?.windowSeconds, 604_800);
    assert.equal(snapshot.plan, 'max');
    assert.equal(snapshot.resetCreditsAvailable, null);
    assert.equal(formatPanel(snapshot, 'Claude'), 'Claude 5h 64% · W 91%');
});

test('Claude usage handles missing windows and rejects empty payloads', async () => {
    const {parseClaudeUsageResponse} = await import('../extension/model.js');
    const snapshot = parseClaudeUsageResponse({five_hour: null, seven_day: {utilization: 120, resets_at: null}});
    assert.equal(snapshot.fiveHour, null);
    assert.equal(snapshot.weekly?.remainingPercent, 0);
    assert.equal(snapshot.weekly?.resetAtMs, null);
    assert.throws(() => parseClaudeUsageResponse({five_hour: null, seven_day: null}));
    assert.throws(() => parseClaudeUsageResponse('nope'));
});

test('parses Claude extra usage in minor units with its monthly reset', async () => {
    const {parseClaudeUsageResponse, formatExtraUsage, formatMoney} = await import('../extension/model.js');
    const snapshot = parseClaudeUsageResponse({
        five_hour: {utilization: 10, resets_at: null},
        seven_day: {utilization: 20, resets_at: null},
        extra_usage: {is_enabled: true, monthly_limit: 50000, used_credits: 27140, utilization: 54, currency: 'usd'},
        limits: [{kind: 'spend', group: 'monthly', percent: 54, resets_at: '2026-12-01T00:00:00.000Z'}],
    });

    assert.deepEqual(snapshot.extraUsage, {
        usedMinor: 27140,
        limitMinor: 50000,
        currency: 'USD',
        resetsAtMs: Date.parse('2026-12-01T00:00:00.000Z'),
    });
    assert.equal(
        formatExtraUsage(snapshot.extraUsage),
        `Extra usage · ${formatMoney(27140, 'USD')} / ${formatMoney(50000, 'USD')}`,
    );
    assert.match(formatMoney(27140, 'USD'), /271\.40/);
});

test('Claude extra usage is hidden when disabled or absent', async () => {
    const {parseClaudeUsageResponse, formatExtraUsage} = await import('../extension/model.js');
    const base = {five_hour: {utilization: 10, resets_at: null}};
    assert.equal(parseClaudeUsageResponse(base).extraUsage, null);
    assert.equal(parseClaudeUsageResponse({
        ...base,
        extra_usage: {is_enabled: false, monthly_limit: 50000, used_credits: 100},
    }).extraUsage, null);

    const unlimited = parseClaudeUsageResponse({
        ...base,
        extra_usage: {is_enabled: true, monthly_limit: null, used_credits: 1200, currency: null},
        limits: [],
    }).extraUsage;
    assert.deepEqual(unlimited, {usedMinor: 1200, limitMinor: null, currency: 'USD', resetsAtMs: null});
    assert.match(formatExtraUsage(unlimited), /^Extra usage · .*12\.00 used$/);
    assert.equal(formatExtraUsage(null), '');
});

test('parses agy usage --json Gemini 5-hour and weekly buckets', async () => {
    const {parseGeminiUsageResponse} = await import('../extension/model.js');
    const snapshot = parseGeminiUsageResponse({
        status: 'SUCCESS',
        command: {
            name: 'usage',
            data: {
                groups: [
                    {
                        name: 'Gemini Models',
                        buckets: [
                            {
                                id: 'gemini-weekly',
                                name: 'Weekly Limit Remaining',
                                window: 'weekly',
                                remaining_fraction: 0.9617,
                                reset_time: '2026-12-15T16:25:59Z',
                            },
                            {
                                id: 'gemini-5h',
                                name: 'Five Hour Limit Remaining',
                                window: '5h',
                                remaining_fraction: 0.8736,
                                reset_time: '2026-12-09T13:33:59Z',
                            },
                        ],
                    },
                    {
                        name: 'Claude and GPT models',
                        buckets: [
                            {id: '3p-weekly', window: 'weekly', remaining_fraction: 1},
                            {id: '3p-5h', window: '5h', remaining_fraction: 1},
                        ],
                    },
                ],
            },
        },
    }, null, 1234);

    assert.equal(Math.round(snapshot.fiveHour?.remainingPercent ?? 0), 87);
    assert.equal(snapshot.fiveHour?.resetAtMs, Date.parse('2026-12-09T13:33:59Z'));
    assert.equal(Math.round(snapshot.weekly?.remainingPercent ?? 0), 96);
    assert.equal(snapshot.weekly?.resetAtMs, Date.parse('2026-12-15T16:25:59Z'));
    assert.equal(formatPanel(snapshot, 'Gemini'), 'Gemini 5h 87% · W 96%');
});

test('Gemini usage handles missing windows and rejects empty payloads', async () => {
    const {parseGeminiUsageResponse} = await import('../extension/model.js');
    const weeklyOnly = parseGeminiUsageResponse({
        command: {
            data: {
                groups: [{
                    name: 'Gemini Models',
                    buckets: [{id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.5}],
                }],
            },
        },
    });
    assert.equal(weeklyOnly.fiveHour, null);
    assert.equal(weeklyOnly.weekly?.remainingPercent, 50);
    assert.equal(formatPanel(weeklyOnly, 'Gemini'), 'Gemini W 50%');

    assert.throws(() => parseGeminiUsageResponse({command: {data: {groups: []}}}));
    assert.throws(() => parseGeminiUsageResponse({}));
});
