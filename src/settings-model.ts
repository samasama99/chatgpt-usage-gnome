// SPDX-License-Identifier: GPL-2.0-or-later

export type PanelPosition = 'left' | 'center' | 'right';

export type ProviderId = 'chatgpt' | 'claude' | 'gemini';
export type ProviderSetting = 'auto' | string;

/** Display order: Claude first, then ChatGPT, then Gemini. */
export const ALL_PROVIDERS: readonly ProviderId[] = ['claude', 'chatgpt', 'gemini'];

export const PROVIDER_NAMES: Readonly<Record<ProviderId, string>> = {
    chatgpt: 'ChatGPT',
    claude: 'Claude',
    gemini: 'Gemini',
};

export const PROVIDER_SHORT_NAMES: Readonly<Record<ProviderId, string>> = {
    chatgpt: 'GPT',
    claude: 'Claude',
    gemini: 'Gemini',
};

export interface IndicatorPreferences {
    readonly showPanelIcon: boolean;
    readonly panelPosition: PanelPosition;
    readonly panelBackgroundEnabled: boolean;
    readonly panelBackgroundColor: string;
}

export const DEFAULT_PANEL_BACKGROUND_COLOR = '#3584e4';

export function normalizePanelPosition(value: string): PanelPosition {
    return value === 'left' || value === 'center' || value === 'right'
        ? value
        : 'right';
}

export function normalizePanelColor(value: string): string {
    const trimmed = value.trim();
    return /^#[0-9a-fA-F]{6}$/.test(trimmed)
        ? trimmed.toLowerCase()
        : DEFAULT_PANEL_BACKGROUND_COLOR;
}

export function normalizeProviderSetting(value: string): ProviderSetting {
    const trimmed = value.trim().toLowerCase();
    if (trimmed === '' || trimmed === 'auto')
        return 'auto';
    if (trimmed === 'both' || trimmed === 'all')
        return ALL_PROVIDERS.join(',');

    const selected = new Set(
        trimmed
            .split(',')
            .map(part => part.trim())
            .filter((part): part is ProviderId => (ALL_PROVIDERS as readonly string[]).includes(part)),
    );
    if (selected.size === 0)
        return 'auto';

    return ALL_PROVIDERS.filter(id => selected.has(id)).join(',');
}

/**
 * Resolve which usage providers to show. In `auto` mode every provider with a
 * local login is shown; when no login is found at all, all are shown so the
 * popup can explain how to sign in. Otherwise a comma-separated list of
 * provider IDs selects any subset of providers.
 */
export function resolveProviders(
    setting: ProviderSetting,
    loggedIn: Readonly<Record<ProviderId, boolean>>,
): readonly ProviderId[] {
    const normalized = normalizeProviderSetting(setting);
    if (normalized === 'auto') {
        const available = ALL_PROVIDERS.filter(id => loggedIn[id]);
        return available.length > 0 ? available : ALL_PROVIDERS;
    }

    const selected = new Set(normalized.split(','));
    const resolved = ALL_PROVIDERS.filter(id => selected.has(id));
    return resolved.length > 0 ? resolved : ALL_PROVIDERS;
}

export function workspaceRelativeInsertionIndex(
    activityIndex: number,
    rtl: boolean,
    position: PanelPosition,
): number {
    if (position === 'center')
        return 0;

    const visualAfter = position === 'right';
    const logicalAfter = rtl ? !visualAfter : visualAfter;
    return Math.max(0, activityIndex + (logicalAfter ? 1 : 0));
}
