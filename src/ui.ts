// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import type {FetchFailure} from './api.js';
import {
    formatAge,
    formatExtraUsage,
    formatPanel,
    formatReset,
    progressScale,
    type UsageSnapshot,
    type UsageWindow,
} from './model.js';
import type {PollerState} from './poller.js';
import {
    PROVIDER_NAMES,
    PROVIDER_SHORT_NAMES,
    type IndicatorPreferences,
    type ProviderId,
} from './settings-model.js';

const VERTICAL_PROPS = 'orientation' in St.BoxLayout.prototype
    ? {orientation: Clutter.Orientation.VERTICAL}
    : {vertical: true};

const HORIZONTAL_PROPS = 'orientation' in St.BoxLayout.prototype
    ? {orientation: Clutter.Orientation.HORIZONTAL}
    : {vertical: false};

type OpenListener = () => void;
type RefreshListener = () => void;
type PreferencesListener = () => void;

class ProgressBar {
    readonly actor: St.Bin;
    private readonly fill: St.Widget;

    constructor() {
        this.fill = new St.Widget({
            style_class: 'usage-progress-fill',
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            height: 5,
        });
        this.fill.set_pivot_point(0, 0.5);

        this.actor = new St.Bin({
            style_class: 'usage-progress-track',
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            height: 5,
        });
        this.actor.set_child(this.fill);
        this.update(0);
    }

    update(remainingPercent: number): void {
        const percent = Math.max(0, Math.min(100, remainingPercent));

        // Keep the child allocated at the full track width and only transform the
        // painted width. This avoids a preferred-size feedback loop in St.BoxLayout
        // that made the bar change size each time the popup was reopened.
        this.fill.scale_x = progressScale(percent);

        if (percent <= 10)
            this.fill.set_style_class_name('usage-progress-fill usage-progress-critical');
        else if (percent <= 25)
            this.fill.set_style_class_name('usage-progress-fill usage-progress-warning');
        else
            this.fill.set_style_class_name('usage-progress-fill');
    }
}

class UsageRow {
    readonly actor: St.BoxLayout;
    private readonly defaultName: string;
    private readonly title: St.Label;
    private readonly value: St.Label;
    private readonly reset: St.Label;
    private readonly progress: ProgressBar;

    constructor(name: string) {
        this.defaultName = name;
        this.actor = new St.BoxLayout({
            ...VERTICAL_PROPS,
            style_class: 'usage-usage-card',
            x_expand: true,
        } as never);

        const header = new St.BoxLayout({
            ...HORIZONTAL_PROPS,
            style_class: 'usage-usage-header',
            x_expand: true,
        } as never);

        this.title = new St.Label({
            text: name,
            style_class: 'usage-usage-title',
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.value = new St.Label({
            text: '--',
            style_class: 'usage-usage-value',
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
        });

        header.add_child(this.title);
        header.add_child(this.value);

        this.progress = new ProgressBar();
        this.reset = new St.Label({
            text: '',
            style_class: 'usage-reset',
        });

        this.actor.add_child(header);
        this.actor.add_child(this.progress.actor);
        this.actor.add_child(this.reset);
    }

    update(window: UsageWindow | null, nowMs: number): void {
        this.title.text = window?.label ?? this.defaultName;

        if (window === null) {
            this.value.text = '--';
            this.progress.update(0);
            this.reset.text = 'Not available for this account';
            return;
        }

        this.value.text = `${Math.round(window.remainingPercent)}%`;
        this.progress.update(window.remainingPercent);
        this.reset.text = formatReset(window.resetAtMs, nowMs);
    }
}

function errorText(error: FetchFailure | null): string {
    if (error === null)
        return '';

    switch (error.kind) {
    case 'auth':
        return error.message;
    case 'rate-limit':
        return 'Rate limited · showing the last known values';
    case 'network':
        return 'Offline · showing the last known values';
    case 'server':
        return 'Usage service unavailable · showing the last known values';
    case 'invalid-response':
        return 'Usage response changed · showing the last known values';
    }
}

function displayPlan(plan: string | null): string {
    if (plan === null || plan.length === 0)
        return '';
    const formatted = plan.charAt(0).toUpperCase() + plan.slice(1);
    if (formatted.includes(' ') || /\bplan$/i.test(formatted))
        return formatted;
    return `${formatted} plan`;
}

function billingText(snapshot: UsageSnapshot | null): string {
    const activeUntil = snapshot?.planActiveUntilMs ?? null;
    if (activeUntil === null)
        return '';

    const formatted = new Date(activeUntil).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
    });
    if (snapshot?.willRenew === true)
        return `Next billing · ${formatted}`;
    if (snapshot?.willRenew === false)
        return `Plan active until · ${formatted}`;
    return `Subscription date · ${formatted}`;
}

function shortDate(ms: number): string {
    return new Date(ms).toLocaleDateString(undefined, {month: 'short', day: 'numeric'});
}

function extraUsageText(snapshot: UsageSnapshot | null): string {
    const extra = snapshot?.extraUsage ?? null;
    const text = formatExtraUsage(extra);
    if (text.length === 0 || extra?.resetsAtMs == null)
        return text;
    return `${text} · resets ${shortDate(extra.resetsAtMs)}`;
}

/** Usage cards and metadata for one provider (ChatGPT, Claude, or Gemini). */
class ProviderSection {
    readonly actor: St.BoxLayout;
    private readonly planLabel: St.Label;
    private readonly metaLabel: St.Label;
    private readonly fiveHourRow: UsageRow;
    private readonly weeklyRow: UsageRow;
    private readonly errorLabel: St.Label;

    constructor(provider: ProviderId) {
        this.actor = new St.BoxLayout({
            ...VERTICAL_PROPS,
            style_class: 'usage-provider',
            x_expand: true,
        } as never);

        const heading = new St.BoxLayout({
            ...HORIZONTAL_PROPS,
            style_class: 'usage-provider-heading',
            x_expand: true,
        } as never);
        heading.add_child(new St.Label({
            text: PROVIDER_NAMES[provider],
            style_class: 'usage-provider-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this.planLabel = new St.Label({
            text: '',
            style_class: 'usage-plan',
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
        });
        heading.add_child(this.planLabel);

        this.metaLabel = new St.Label({
            text: '',
            style_class: 'usage-plan',
        });

        this.fiveHourRow = new UsageRow('5-hour');
        this.weeklyRow = new UsageRow('Weekly');

        this.errorLabel = new St.Label({
            text: '',
            style_class: 'usage-error',
        });
        this.errorLabel.clutter_text.line_wrap = true;

        this.actor.add_child(heading);
        this.actor.add_child(this.metaLabel);
        this.actor.add_child(this.fiveHourRow.actor);
        this.actor.add_child(this.weeklyRow.actor);
        this.actor.add_child(this.errorLabel);
    }

    update(state: PollerState | null, nowMs: number): void {
        const snapshot = state?.usage ?? null;

        this.planLabel.text = displayPlan(snapshot?.plan ?? null);
        this.planLabel.visible = this.planLabel.text.length > 0;

        const resetCredits = snapshot?.resetCreditsAvailable ?? null;
        const meta = [
            resetCredits === null ? '' : `Reset credits · ${resetCredits}`,
            billingText(snapshot),
            extraUsageText(snapshot),
        ].filter(text => text.length > 0);
        this.metaLabel.text = meta.join('  ·  ');
        this.metaLabel.visible = meta.length > 0;

        this.fiveHourRow.update(snapshot?.fiveHour ?? null, nowMs);
        this.weeklyRow.update(snapshot?.weekly ?? null, nowMs);

        const message = errorText(state?.error ?? null);
        this.errorLabel.text = message;
        this.errorLabel.visible = message.length > 0;
    }
}

export class UsageIndicator {
    readonly button: PanelMenu.Button;

    private readonly providers: readonly ProviderId[];
    private readonly panelBox: St.BoxLayout;
    private readonly panelIcon: St.Icon;
    private readonly panelLabel: St.Label;
    private readonly sections: ReadonlyMap<ProviderId, ProviderSection>;
    private readonly footerLabel: St.Label;
    private readonly onOpen: OpenListener;
    private readonly onRefresh: RefreshListener;
    private readonly onOpenPreferences: PreferencesListener;

    private readonly states = new Map<ProviderId, PollerState>();
    private popupTickId = 0;
    private openStateSignalId = 0;
    private preferences: IndicatorPreferences;

    constructor(
        iconPath: string,
        providers: readonly ProviderId[],
        preferences: IndicatorPreferences,
        onOpen: OpenListener,
        onRefresh: RefreshListener,
        onOpenPreferences: PreferencesListener,
    ) {
        this.providers = providers;
        this.onOpen = onOpen;
        this.onRefresh = onRefresh;
        this.onOpenPreferences = onOpenPreferences;
        this.preferences = preferences;
        const usageIcon = new Gio.FileIcon({
            file: Gio.File.new_for_path(iconPath),
        });

        this.button = new PanelMenu.Button(0.0, 'AI Usage');

        this.panelBox = new St.BoxLayout({
            ...HORIZONTAL_PROPS,
            style_class: 'usage-panel',
            y_align: Clutter.ActorAlign.CENTER,
        } as never);
        this.panelIcon = new St.Icon({
            gicon: usageIcon,
            style_class: 'system-status-icon usage-panel-icon',
            icon_size: 16,
        });
        this.panelBox.add_child(this.panelIcon);
        this.panelLabel = new St.Label({
            text: this.panelText(),
            style_class: 'usage-panel-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.panelBox.add_child(this.panelLabel);
        this.button.add_child(this.panelBox);

        const contentItem = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            activate: false,
            hover: false,
            can_focus: false,
        });

        const content = new St.BoxLayout({
            ...VERTICAL_PROPS,
            style_class: 'usage-popup',
            x_expand: true,
            width: 350,
        } as never);

        const header = new St.BoxLayout({
            ...HORIZONTAL_PROPS,
            style_class: 'usage-header',
            x_expand: true,
        } as never);

        const iconShell = new St.Bin({
            style_class: 'usage-header-icon-shell',
            y_align: Clutter.ActorAlign.CENTER,
        });
        iconShell.set_child(new St.Icon({
            gicon: usageIcon,
            style_class: 'usage-header-icon',
            icon_size: 22,
        }));
        header.add_child(iconShell);
        header.add_child(new St.Label({
            text: 'AI Usage',
            style_class: 'usage-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));

        content.add_child(header);

        const sections = new Map<ProviderId, ProviderSection>();
        providers.forEach((provider, index) => {
            if (index > 0) {
                content.add_child(new St.Widget({
                    style_class: 'usage-section-divider',
                    height: 1,
                    x_expand: true,
                }));
            }
            const section = new ProviderSection(provider);
            sections.set(provider, section);
            content.add_child(section.actor);
        });
        this.sections = sections;

        this.footerLabel = new St.Label({
            text: 'Not updated yet',
            style_class: 'usage-footer',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const footer = new St.BoxLayout({
            ...HORIZONTAL_PROPS,
            style_class: 'usage-footer-row',
            x_expand: true,
        } as never);
        footer.add_child(this.footerLabel);

        const settingsButton = new St.Button({
            label: 'Settings',
            style_class: 'usage-button',
            can_focus: true,
            reactive: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        settingsButton.connect('clicked', () => this.onOpenPreferences());
        footer.add_child(settingsButton);

        const refreshButton = new St.Button({
            label: 'Refresh',
            style_class: 'usage-button',
            can_focus: true,
            reactive: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        refreshButton.connect('clicked', () => this.onRefresh());
        footer.add_child(refreshButton);

        content.add_child(footer);
        contentItem.add_child(content);

        (this.button.menu as any).addMenuItem(contentItem);

        this.openStateSignalId = (this.button.menu as any).connect(
            'open-state-changed',
            (_menu: unknown, open: boolean) => {
                if (open) {
                    this.onOpen();
                    this.startPopupTick();
                    this.render();
                } else {
                    this.stopPopupTick();
                }
            },
        );

        this.applyPreferences(preferences);
        this.render();
    }

    applyPreferences(preferences: IndicatorPreferences): void {
        this.preferences = preferences;
        this.panelIcon.visible = preferences.showPanelIcon;

        if (preferences.panelBackgroundEnabled) {
            this.panelBox.set_style(
                `background-color: ${preferences.panelBackgroundColor}; ` +
                'border-radius: 8px; padding: 2px 7px;',
            );
        } else {
            this.panelBox.set_style(null);
        }
    }

    update(state: PollerState): void {
        this.states.set(state.provider, state);
        this.render();
    }

    private panelText(): string {
        const multiple = this.providers.length > 1;
        return this.providers
            .map(provider => formatPanel(
                this.states.get(provider)?.usage ?? null,
                multiple ? PROVIDER_SHORT_NAMES[provider] : null,
            ))
            .join('   ');
    }

    private footerText(nowMs: number): string {
        const states = this.providers.map(provider => this.states.get(provider) ?? null);
        if (states.some(state => state?.updating === true))
            return 'Updating…';

        // Show the age of the stalest provider so nothing looks fresher than it is.
        const successes = states.map(state => state?.lastSuccessMs ?? null);
        const oldest = successes.includes(null)
            ? successes.find(value => value !== null) ?? null
            : Math.min(...(successes as number[]));
        return formatAge(oldest, nowMs);
    }

    private render(): void {
        const nowMs = Date.now();

        this.panelLabel.text = this.panelText();
        for (const [provider, section] of this.sections)
            section.update(this.states.get(provider) ?? null, nowMs);
        this.footerLabel.text = this.footerText(nowMs);
    }

    private startPopupTick(): void {
        this.stopPopupTick();
        this.popupTickId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 60, () => {
            this.render();
            return GLib.SOURCE_CONTINUE;
        });
    }

    private stopPopupTick(): void {
        if (this.popupTickId === 0)
            return;
        GLib.source_remove(this.popupTickId);
        this.popupTickId = 0;
    }

    destroy(): void {
        this.stopPopupTick();
        if (this.openStateSignalId !== 0) {
            (this.button.menu as any).disconnect(this.openStateSignalId);
            this.openStateSignalId = 0;
        }
        this.button.destroy();
    }
}
