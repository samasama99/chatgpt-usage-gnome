// SPDX-License-Identifier: GPL-2.0-or-later

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const POSITIONS = ['left', 'center', 'right'];
const POSITION_LABELS = ['Left', 'Center', 'Right'];
const PROVIDER_OPTIONS = [
    {id: 'claude', title: 'Claude', subtitle: 'Uses your local Claude Code sign-in.'},
    {id: 'chatgpt', title: 'ChatGPT', subtitle: 'Uses your local Codex sign-in.'},
    {id: 'gemini', title: 'Gemini', subtitle: 'Uses your local Antigravity (`agy`) sign-in.'},
];

function parseProvidersSetting(value) {
    const trimmed = value.trim().toLowerCase();
    if (trimmed === '' || trimmed === 'auto')
        return {auto: true, enabled: new Set(PROVIDER_OPTIONS.map(p => p.id))};
    if (trimmed === 'both' || trimmed === 'all')
        return {auto: false, enabled: new Set(PROVIDER_OPTIONS.map(p => p.id))};

    const valid = new Set(PROVIDER_OPTIONS.map(p => p.id));
    const enabled = new Set(
        trimmed.split(',').map(part => part.trim()).filter(part => valid.has(part)),
    );
    if (enabled.size === 0)
        return {auto: true, enabled: new Set(PROVIDER_OPTIONS.map(p => p.id))};

    return {auto: false, enabled};
}

export default class AIUsagePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;
        window.set_default_size(520, 500);
        window.search_enabled = true;

        const page = new Adw.PreferencesPage({
            title: 'General',
            icon_name: 'preferences-system-symbolic',
        });
        window.add(page);

        const providerGroup = new Adw.PreferencesGroup({
            title: 'Subscriptions',
            description: 'Choose which subscriptions appear in the panel and popup.',
        });
        page.add(providerGroup);

        let syncingProviders = false;

        const autoRow = new Adw.SwitchRow({
            title: 'Automatic',
            subtitle: 'Show every service you are signed in to.',
        });
        providerGroup.add(autoRow);

        const providerRows = new Map();
        for (const option of PROVIDER_OPTIONS) {
            const row = new Adw.SwitchRow({
                title: option.title,
                subtitle: option.subtitle,
            });
            providerRows.set(option.id, row);
            providerGroup.add(row);
        }

        const syncProviderControls = () => {
            syncingProviders = true;
            const parsed = parseProvidersSetting(settings.get_string('providers'));
            autoRow.active = parsed.auto;
            for (const option of PROVIDER_OPTIONS) {
                const row = providerRows.get(option.id);
                row.active = parsed.enabled.has(option.id);
                row.sensitive = !parsed.auto;
            }
            syncingProviders = false;
        };

        const saveSelectedProviders = () => {
            if (syncingProviders)
                return;
            if (autoRow.active) {
                settings.set_string('providers', 'auto');
                return;
            }
            const selected = PROVIDER_OPTIONS
                .map(option => option.id)
                .filter(id => providerRows.get(id).active);
            settings.set_string('providers', selected.length > 0 ? selected.join(',') : 'auto');
        };

        autoRow.connect('notify::active', () => {
            if (syncingProviders)
                return;
            for (const row of providerRows.values())
                row.sensitive = !autoRow.active;
            saveSelectedProviders();
        });

        for (const row of providerRows.values())
            row.connect('notify::active', saveSelectedProviders);

        settings.connect('changed::providers', syncProviderControls);
        syncProviderControls();

        const panelGroup = new Adw.PreferencesGroup({
            title: 'Panel',
            description: 'Choose how AI Usage appears in the GNOME top bar.',
        });
        page.add(panelGroup);

        const showIcon = new Adw.SwitchRow({
            title: 'Show panel icon',
            subtitle: 'Hide the icon and keep only the 5-hour and weekly percentages.',
        });
        settings.bind('show-panel-icon', showIcon, 'active', Gio.SettingsBindFlags.DEFAULT);
        panelGroup.add(showIcon);

        const positionModel = Gtk.StringList.new(POSITION_LABELS);
        const position = new Adw.ComboRow({
            title: 'Panel position',
            subtitle: 'Left = before workspace controls, Right = after them, Center = middle of the panel.',
            model: positionModel,
        });
        const currentPosition = settings.get_string('panel-position');
        position.selected = Math.max(0, POSITIONS.indexOf(currentPosition));
        position.connect('notify::selected', () => {
            settings.set_string('panel-position', POSITIONS[position.selected] ?? 'right');
        });
        settings.connect('changed::panel-position', () => {
            const next = POSITIONS.indexOf(settings.get_string('panel-position'));
            if (next >= 0 && position.selected !== next)
                position.selected = next;
        });
        panelGroup.add(position);

        const backgroundEnabled = new Adw.SwitchRow({
            title: 'Panel background',
            subtitle: 'Add a rounded background behind this extension in the top bar.',
        });
        settings.bind(
            'panel-background-enabled',
            backgroundEnabled,
            'active',
            Gio.SettingsBindFlags.DEFAULT,
        );
        panelGroup.add(backgroundEnabled);

        const backgroundColor = new Adw.EntryRow({
            title: 'Background color (#RRGGBB)',
            text: settings.get_string('panel-background-color'),
        });
        backgroundColor.connect('changed', () => {
            const value = backgroundColor.text.trim();
            if (/^#[0-9a-fA-F]{6}$/.test(value))
                settings.set_string('panel-background-color', value.toLowerCase());
        });
        settings.connect('changed::panel-background-color', () => {
            const value = settings.get_string('panel-background-color');
            if (backgroundColor.text !== value)
                backgroundColor.text = value;
        });
        settings.bind(
            'panel-background-enabled',
            backgroundColor,
            'sensitive',
            Gio.SettingsBindFlags.DEFAULT,
        );
        panelGroup.add(backgroundColor);

        const resetGroup = new Adw.PreferencesGroup({
            title: 'Defaults',
        });
        page.add(resetGroup);

        const resetRow = new Adw.ActionRow({
            title: 'Reset settings',
            subtitle: 'Restore automatic subscriptions, the icon, right-side position, and transparent background.',
        });
        const resetButton = new Gtk.Button({
            label: 'Reset',
            valign: Gtk.Align.CENTER,
        });
        resetButton.add_css_class('destructive-action');
        resetButton.connect('clicked', () => {
            for (const key of [
                'providers',
                'show-panel-icon',
                'panel-position',
                'panel-background-enabled',
                'panel-background-color',
            ])
                settings.reset(key);
        });
        resetRow.add_suffix(resetButton);
        resetGroup.add(resetRow);
    }
}
