/* cc-turtle-panel.c
 *
 * Desktop & Dock panel: Dock, Top Bar, Windows (merged from Multitasking),
 * Spotlight, and Clipboard History.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-panel.h"
#include "cc-turtle-pip-page.h"
#include "cc-turtle-resources.h"
#include "shell/cc-window.h"

#include <glib/gi18n.h>

#define TURTLE_SCHEMA "org.gnome.shell.turtle"
#define TURTLE_CLIPBOARD_SCHEMA "org.gnome.shell.turtle.clipboard"

enum {
    PROP_0,
    PROP_PARAMETERS,
};

static const char *const DOCK_HIDE_MODES[] = {
    "dodge-windows",
    "always-hide",
    "overview-only",
};

static const char *const DOCK_HIDE_SUBTITLES[] = {
    N_("Hide when covered by a window"),
    N_("Stay hidden until revealed"),
    N_("Only show in the Overview"),
};

static const char *const DOCK_CLICK_ACTIONS[] = {
    "show-previews",
    "focus-first",
    "focus-only",
};

static const char *const DOCK_CLICK_SUBTITLES[] = {
    N_("Show window previews when an app has more than one window"),
    N_("Focus the last used window; click again for previews"),
    N_("Focus the last used window; right-click lists all windows"),
};

/* Dock edge reveal slider notches, left to right (firmest -> instant touch). */
static const char *const DOCK_REVEAL_MODES[] = {
    "extra",
    "standard",
    "sensitive",
    "instant",
};

static const char *const DOCK_REVEAL_SUBTITLES[] = {
    N_("Strong push at the bottom edge"),
    N_("Standard push at the bottom edge"),
    N_("Light push at the bottom edge"),
    N_("Show immediately when touching the bottom edge"),
};

static const char *const PANEL_HIDE_MODES[] = {
    "fullscreen",
    "fullscreen-maximized",
    "fullscreen-maximized-tiled",
};

static const char *const PANEL_HIDE_SUBTITLES[] = {
    N_("Hide only in fullscreen"),
    N_("Hide for maximized and fullscreen windows"),
    N_("Hide for tiled, maximized, and fullscreen windows"),
};

static const char *const PANEL_REVEAL_MODES[] = {
    "never",
    "windowed",
    "always",
};

static const char *const PANEL_REVEAL_SUBTITLES[] = {
    N_("Stays hidden until you open the Overview"),
    N_("Push the top edge over maximized or tiled windows"),
    N_("Push the top edge, including in fullscreen"),
};

static const char *const SPOTLIGHT_SWIPE_ACTIONS[] = {
    "none",
    "apps",
    "search",
};

struct _CcTurtlePanel {
    CcPanel parent_instance;

    GSettings *settings;
    GSettings *clipboard_settings;
    GSettings *interface_settings;
    GSettings *mutter_settings;
    GSettings *app_switcher_settings;
    GSettings *wm_keybindings_settings;
    GSettings *session_settings;
    gboolean updating;

    AdwPreferencesPage *page;

    AdwComboRow *dock_hide_mode_row;
    AdwActionRow *dock_reveal_row;
    GtkAdjustment *dock_reveal_adjustment;
    AdwComboRow *dock_click_action_row;
    AdwSwitchRow *dock_scroll_workspaces_row;
    AdwSwitchRow *dock_show_apps_button_row;
    AdwSwitchRow *quick_workspace_scroll_row;
    AdwSwitchRow *dock_drop_minimize_row;
    GtkScale *dock_icon_size_scale;
    GtkLabel *dock_icon_size_label;
    GtkAdjustment *dock_icon_size_adjustment;

    AdwComboRow *panel_hide_mode_row;
    AdwSwitchRow *panel_fullscreen_reveal_row;
    AdwComboRow *panel_edge_reveal_row;
    AdwSwitchRow *panel_transparent_row;

    AdwSwitchRow *hot_corner_row;
    AdwSwitchRow *edge_tiling_row;
    AdwComboRow *app_switcher_row;
    AdwSwitchRow *save_restore_row;

    AdwComboRow *spotlight_swipe_row;
    GtkShortcutLabel *spotlight_shortcut_label;

    AdwPreferencesGroup *clipboard_group;
    AdwSwitchRow *clipboard_enabled_row;
    AdwSwitchRow *clipboard_images_row;
    AdwSpinRow *clipboard_max_items_row;
    AdwSwitchRow *clipboard_persist_row;
    AdwActionRow *clipboard_shortcut_row;
    GtkShortcutLabel *clipboard_shortcut_label;
};

CC_PANEL_REGISTER (CcTurtlePanel, cc_turtle_panel)

static guint
find_choice_index (const char *const *choices, gsize n_choices, const char *value, guint fallback)
{
    for (gsize i = 0; i < n_choices; i++) {
        if (g_strcmp0 (choices[i], value) == 0)
            return (guint) i;
    }
    return fallback;
}

static gboolean
has_key (GSettings *settings, const char *key)
{
    g_autoptr(GSettingsSchema) schema = NULL;

    if (settings == NULL)
        return FALSE;
    g_object_get (settings, "settings-schema", &schema, NULL);
    return schema != NULL && g_settings_schema_has_key (schema, key);
}

/* ---- Dock --------------------------------------------------------------- */

static void
sync_dock_hide_mode (CcTurtlePanel *self)
{
    g_autofree char *val = g_settings_get_string (self->settings, "dock-hide-mode");
    guint idx = find_choice_index (DOCK_HIDE_MODES, G_N_ELEMENTS (DOCK_HIDE_MODES), val, 0);

    self->updating = TRUE;
    adw_combo_row_set_selected (self->dock_hide_mode_row, idx);
    self->updating = FALSE;

    adw_action_row_set_subtitle (ADW_ACTION_ROW (self->dock_hide_mode_row),
                                 _(DOCK_HIDE_SUBTITLES[idx]));
    gtk_widget_set_visible (GTK_WIDGET (self->dock_reveal_row),
                            g_strcmp0 (DOCK_HIDE_MODES[idx], "overview-only") != 0);
}

static void
on_dock_hide_mode_changed (CcTurtlePanel *self)
{
    guint idx;

    if (self->updating || !self->settings)
        return;

    idx = adw_combo_row_get_selected (self->dock_hide_mode_row);
    if (idx < G_N_ELEMENTS (DOCK_HIDE_MODES)) {
        g_settings_set_string (self->settings, "dock-hide-mode", DOCK_HIDE_MODES[idx]);
        sync_dock_hide_mode (self);
    }
}

static void
sync_dock_reveal (CcTurtlePanel *self)
{
    g_autofree char *val = g_settings_get_string (self->settings, "dock-pressure-sensitivity");
    guint idx = find_choice_index (DOCK_REVEAL_MODES, G_N_ELEMENTS (DOCK_REVEAL_MODES), val, 1);

    self->updating = TRUE;
    gtk_adjustment_set_value (self->dock_reveal_adjustment, (double) idx);
    self->updating = FALSE;

    adw_action_row_set_subtitle (self->dock_reveal_row, _(DOCK_REVEAL_SUBTITLES[idx]));
}

static void
on_dock_reveal_changed (CcTurtlePanel *self)
{
    double value;
    guint idx;
    g_autofree char *current = NULL;

    if (self->updating || !self->settings)
        return;

    value = gtk_adjustment_get_value (self->dock_reveal_adjustment);
    idx = (guint) CLAMP ((int) (value + 0.5), 0, (int) G_N_ELEMENTS (DOCK_REVEAL_MODES) - 1);
    if (value != (double) idx) {
        self->updating = TRUE;
        gtk_adjustment_set_value (self->dock_reveal_adjustment, (double) idx);
        self->updating = FALSE;
    }

    adw_action_row_set_subtitle (self->dock_reveal_row, _(DOCK_REVEAL_SUBTITLES[idx]));
    current = g_settings_get_string (self->settings, "dock-pressure-sensitivity");
    if (g_strcmp0 (current, DOCK_REVEAL_MODES[idx]) != 0)
        g_settings_set_string (self->settings, "dock-pressure-sensitivity", DOCK_REVEAL_MODES[idx]);
}

static void
sync_dock_click_action (CcTurtlePanel *self)
{
    g_autofree char *val = NULL;
    guint idx = 0;

    if (has_key (self->settings, "dock-click-action")) {
        val = g_settings_get_string (self->settings, "dock-click-action");
        idx = find_choice_index (DOCK_CLICK_ACTIONS, G_N_ELEMENTS (DOCK_CLICK_ACTIONS), val, 0);
    }

    self->updating = TRUE;
    adw_combo_row_set_selected (self->dock_click_action_row, idx);
    self->updating = FALSE;

    adw_action_row_set_subtitle (ADW_ACTION_ROW (self->dock_click_action_row),
                                 _(DOCK_CLICK_SUBTITLES[idx]));
}

static void
on_dock_click_action_changed (CcTurtlePanel *self)
{
    guint idx;

    if (self->updating || !has_key (self->settings, "dock-click-action"))
        return;

    idx = adw_combo_row_get_selected (self->dock_click_action_row);
    if (idx < G_N_ELEMENTS (DOCK_CLICK_ACTIONS)) {
        g_settings_set_string (self->settings, "dock-click-action", DOCK_CLICK_ACTIONS[idx]);
        sync_dock_click_action (self);
    }
}

static void
sync_icon_size (CcTurtlePanel *self)
{
    int size = g_settings_get_int (self->settings, "dock-icon-size");
    g_autofree char *text = g_strdup_printf ("%d px", size);

    self->updating = TRUE;
    gtk_adjustment_set_value (self->dock_icon_size_adjustment, (double) size);
    gtk_label_set_text (self->dock_icon_size_label, text);
    self->updating = FALSE;
}

static void
on_dock_icon_size_changed (CcTurtlePanel *self)
{
    int size;
    g_autofree char *text = NULL;

    if (self->updating || !self->settings)
        return;

    size = (int) gtk_adjustment_get_value (self->dock_icon_size_adjustment);
    size = CLAMP ((size / 2) * 2, 24, 64);
    text = g_strdup_printf ("%d px", size);
    gtk_label_set_text (self->dock_icon_size_label, text);

    if (g_settings_get_int (self->settings, "dock-icon-size") != size)
        g_settings_set_int (self->settings, "dock-icon-size", size);
}

/* ---- Top Bar ------------------------------------------------------------ */

static const char *
get_panel_reveal_mode (CcTurtlePanel *self)
{
    if (has_key (self->settings, "panel-edge-reveal-mode")) {
        g_autofree char *mode = g_settings_get_string (self->settings, "panel-edge-reveal-mode");
        guint idx = find_choice_index (PANEL_REVEAL_MODES, G_N_ELEMENTS (PANEL_REVEAL_MODES), mode, 0);
        return PANEL_REVEAL_MODES[idx];
    }
    return g_settings_get_boolean (self->settings, "panel-edge-reveal") ? "windowed" : "never";
}

static void
set_panel_reveal_mode (CcTurtlePanel *self, const char *mode)
{
    if (has_key (self->settings, "panel-edge-reveal-mode"))
        g_settings_set_string (self->settings, "panel-edge-reveal-mode", mode);
    if (has_key (self->settings, "panel-edge-reveal"))
        g_settings_set_boolean (self->settings, "panel-edge-reveal",
                                g_strcmp0 (mode, "never") != 0);
}

static void
sync_panel_controls (CcTurtlePanel *self)
{
    g_autofree char *hide_val = g_settings_get_string (self->settings, "panel-hide-mode");
    guint hide_idx = find_choice_index (PANEL_HIDE_MODES, G_N_ELEMENTS (PANEL_HIDE_MODES), hide_val, 0);
    gboolean fullscreen_only = (hide_idx == 0);
    const char *reveal_mode = get_panel_reveal_mode (self);
    guint reveal_idx = find_choice_index (PANEL_REVEAL_MODES, G_N_ELEMENTS (PANEL_REVEAL_MODES),
                                          reveal_mode, 0);

    self->updating = TRUE;
    adw_combo_row_set_selected (self->panel_hide_mode_row, hide_idx);
    adw_switch_row_set_active (self->panel_fullscreen_reveal_row,
                               g_strcmp0 (reveal_mode, "always") == 0);
    adw_combo_row_set_selected (self->panel_edge_reveal_row, reveal_idx);
    self->updating = FALSE;

    adw_action_row_set_subtitle (ADW_ACTION_ROW (self->panel_hide_mode_row),
                                 _(PANEL_HIDE_SUBTITLES[hide_idx]));
    adw_action_row_set_subtitle (ADW_ACTION_ROW (self->panel_edge_reveal_row),
                                 _(PANEL_REVEAL_SUBTITLES[reveal_idx]));

    gtk_widget_set_visible (GTK_WIDGET (self->panel_fullscreen_reveal_row), fullscreen_only);
    gtk_widget_set_visible (GTK_WIDGET (self->panel_edge_reveal_row), !fullscreen_only);
}

static void
on_panel_hide_mode_changed (CcTurtlePanel *self)
{
    guint idx;

    if (self->updating || !self->settings)
        return;

    idx = adw_combo_row_get_selected (self->panel_hide_mode_row);
    if (idx < G_N_ELEMENTS (PANEL_HIDE_MODES)) {
        g_settings_set_string (self->settings, "panel-hide-mode", PANEL_HIDE_MODES[idx]);
        sync_panel_controls (self);
    }
}

static void
on_panel_fullscreen_reveal_changed (CcTurtlePanel *self)
{
    gboolean active;

    if (self->updating || !self->settings)
        return;

    active = adw_switch_row_get_active (self->panel_fullscreen_reveal_row);
    set_panel_reveal_mode (self, active ? "always" : "never");
    sync_panel_controls (self);
}

static void
on_panel_edge_reveal_changed (CcTurtlePanel *self)
{
    guint idx;

    if (self->updating || !self->settings)
        return;

    idx = adw_combo_row_get_selected (self->panel_edge_reveal_row);
    if (idx < G_N_ELEMENTS (PANEL_REVEAL_MODES)) {
        set_panel_reveal_mode (self, PANEL_REVEAL_MODES[idx]);
        sync_panel_controls (self);
    }
}

/* ---- Windows (merged from Multitasking) --------------------------------- */

static void
sync_app_switcher_subtitle (CcTurtlePanel *self)
{
    g_auto(GStrv) bindings = NULL;
    guint keyval = 0;
    GdkModifierType mods = 0;

    if (self->wm_keybindings_settings != NULL)
        bindings = g_settings_get_strv (self->wm_keybindings_settings, "switch-applications");

    if (bindings != NULL && bindings[0] != NULL &&
        gtk_accelerator_parse (bindings[0], &keyval, &mods)) {
        g_autofree char *label = gtk_accelerator_get_label (keyval, mods);
        g_autofree char *subtitle = g_strdup_printf (_("Workspaces shown when pressing %s"), label);
        adw_action_row_set_subtitle (ADW_ACTION_ROW (self->app_switcher_row), subtitle);
    } else {
        adw_action_row_set_subtitle (ADW_ACTION_ROW (self->app_switcher_row),
                                     _("Workspaces shown in the app switcher"));
    }
}

static void
sync_app_switcher (CcTurtlePanel *self)
{
    gboolean current_only = g_settings_get_boolean (self->app_switcher_settings,
                                                    "current-workspace-only");

    self->updating = TRUE;
    adw_combo_row_set_selected (self->app_switcher_row, current_only ? 1 : 0);
    self->updating = FALSE;
    sync_app_switcher_subtitle (self);
}

static void
on_app_switcher_changed (CcTurtlePanel *self)
{
    if (self->updating || self->app_switcher_settings == NULL)
        return;

    g_settings_set_boolean (self->app_switcher_settings, "current-workspace-only",
                            adw_combo_row_get_selected (self->app_switcher_row) == 1);
}

static void
query_supports_restore_cb (GObject *source_object, GAsyncResult *result, gpointer data)
{
    CcTurtlePanel *self = CC_TURTLE_PANEL (data);
    g_autoptr(GVariant) value = NULL;
    g_autoptr(GError) error = NULL;
    gboolean supported = FALSE;

    value = g_dbus_connection_call_finish (G_DBUS_CONNECTION (source_object), result, &error);
    if (value != NULL) {
        g_autoptr(GVariant) unwrapped = NULL;
        g_variant_get (value, "(v)", &unwrapped);
        supported = g_variant_get_boolean (unwrapped);
    } else if (!g_error_matches (error, G_IO_ERROR, G_IO_ERROR_CANCELLED)) {
        g_debug ("Failed to query RestoreSupported: %s", error->message);
    }

    gtk_widget_set_visible (GTK_WIDGET (self->save_restore_row), supported);
}

static void
check_session_supports_save_restore (CcTurtlePanel *self)
{
    g_autoptr(GDBusConnection) bus = g_bus_get_sync (G_BUS_TYPE_SESSION, NULL, NULL);

    if (bus == NULL)
        return;

    g_dbus_connection_call (
        bus, "org.gnome.SessionManager", "/org/gnome/SessionManager",
        "org.freedesktop.DBus.Properties", "Get",
        g_variant_new ("(ss)", "org.gnome.SessionManager", "RestoreSupported"),
        G_VARIANT_TYPE ("(v)"), G_DBUS_CALL_FLAGS_NONE, -1,
        cc_panel_get_cancellable (CC_PANEL (self)),
        query_supports_restore_cb, self);
}

/* ---- Spotlight & Shortcuts ---------------------------------------------- */

static void
sync_spotlight_swipe (CcTurtlePanel *self)
{
    guint idx = 1; /* apps */

    if (has_key (self->settings, "spotlight-swipe-action")) {
        g_autofree char *val = g_settings_get_string (self->settings, "spotlight-swipe-action");
        idx = find_choice_index (SPOTLIGHT_SWIPE_ACTIONS, G_N_ELEMENTS (SPOTLIGHT_SWIPE_ACTIONS),
                                 val, 1);
    } else if (has_key (self->settings, "spotlight-swipe-enabled")) {
        idx = g_settings_get_boolean (self->settings, "spotlight-swipe-enabled") ? 1 : 0;
    }

    self->updating = TRUE;
    adw_combo_row_set_selected (self->spotlight_swipe_row, idx);
    self->updating = FALSE;
}

static void
on_spotlight_swipe_changed (CcTurtlePanel *self)
{
    guint idx;

    if (self->updating || !self->settings)
        return;

    idx = adw_combo_row_get_selected (self->spotlight_swipe_row);
    if (idx >= G_N_ELEMENTS (SPOTLIGHT_SWIPE_ACTIONS))
        return;

    if (has_key (self->settings, "spotlight-swipe-action"))
        g_settings_set_string (self->settings, "spotlight-swipe-action",
                               SPOTLIGHT_SWIPE_ACTIONS[idx]);
    if (has_key (self->settings, "spotlight-swipe-enabled"))
        g_settings_set_boolean (self->settings, "spotlight-swipe-enabled", idx != 0);
}

static void
sync_shortcut (CcTurtlePanel *self, GtkShortcutLabel *label, const char *key)
{
    g_auto(GStrv) bindings = NULL;
    const char *accel;

    if (!has_key (self->settings, key)) {
        gtk_widget_set_visible (GTK_WIDGET (label), FALSE);
        return;
    }
    bindings = g_settings_get_strv (self->settings, key);
    accel = (bindings != NULL && bindings[0] != NULL) ? bindings[0] : "";
    gtk_shortcut_label_set_accelerator (label, accel);
}

static void
on_shortcut_row_activated (CcTurtlePanel *self)
{
    CcWindow *window = CC_WINDOW (gtk_widget_get_root (GTK_WIDGET (self)));
    g_autoptr(GError) error = NULL;
    GVariantBuilder builder;

    g_variant_builder_init (&builder, G_VARIANT_TYPE ("av"));
    g_variant_builder_add (&builder, "v", g_variant_new_string ("shortcuts"));

    if (!cc_window_set_active_panel_from_id (window, "keyboard",
                                             g_variant_builder_end (&builder),
                                             &error)) {
        g_warning ("Failed to open keyboard shortcuts: %s", error->message);
    }
}

/* ---- Clipboard History -------------------------------------------------- */

static void
sync_clipboard_visibility (CcTurtlePanel *self)
{
    gboolean on = self->clipboard_settings != NULL &&
                  g_settings_get_boolean (self->clipboard_settings, "enabled");

    gtk_widget_set_visible (GTK_WIDGET (self->clipboard_images_row), on);
    gtk_widget_set_visible (GTK_WIDGET (self->clipboard_max_items_row), on);
    gtk_widget_set_visible (GTK_WIDGET (self->clipboard_persist_row), on);
    gtk_widget_set_visible (GTK_WIDGET (self->clipboard_shortcut_row), on);
}

static void
setup_clipboard (CcTurtlePanel *self)
{
    GSettingsSchemaSource *source = g_settings_schema_source_get_default ();
    g_autoptr(GSettingsSchema) schema = NULL;

    if (source != NULL)
        schema = g_settings_schema_source_lookup (source, TURTLE_CLIPBOARD_SCHEMA, TRUE);
    if (schema == NULL) {
        gtk_widget_set_visible (GTK_WIDGET (self->clipboard_group), FALSE);
        return;
    }

    self->clipboard_settings = g_settings_new (TURTLE_CLIPBOARD_SCHEMA);
    g_settings_bind (self->clipboard_settings, "enabled",
                     self->clipboard_enabled_row, "active",
                     G_SETTINGS_BIND_DEFAULT);
    g_settings_bind (self->clipboard_settings, "save-images",
                     self->clipboard_images_row, "active",
                     G_SETTINGS_BIND_DEFAULT);
    g_settings_bind (self->clipboard_settings, "max-items",
                     self->clipboard_max_items_row, "value",
                     G_SETTINGS_BIND_DEFAULT);
    g_settings_bind (self->clipboard_settings, "persist",
                     self->clipboard_persist_row, "active",
                     G_SETTINGS_BIND_DEFAULT);

    g_signal_connect_object (self->clipboard_settings, "changed::enabled",
                             G_CALLBACK (sync_clipboard_visibility), self,
                             G_CONNECT_SWAPPED);
    sync_clipboard_visibility (self);
    sync_shortcut (self, self->clipboard_shortcut_label, "toggle-clipboard");
}

static void
on_setting_changed (GSettings *settings, const char *key, CcTurtlePanel *self)
{
    if (g_strcmp0 (key, "dock-hide-mode") == 0)
        sync_dock_hide_mode (self);
    else if (g_strcmp0 (key, "dock-pressure-sensitivity") == 0)
        sync_dock_reveal (self);
    else if (g_strcmp0 (key, "dock-click-action") == 0)
        sync_dock_click_action (self);
    else if (g_strcmp0 (key, "dock-icon-size") == 0)
        sync_icon_size (self);
    else if (g_strcmp0 (key, "panel-hide-mode") == 0 ||
             g_strcmp0 (key, "panel-edge-reveal-mode") == 0 ||
             g_strcmp0 (key, "panel-edge-reveal") == 0)
        sync_panel_controls (self);
    else if (g_strcmp0 (key, "spotlight-swipe-action") == 0 ||
             g_strcmp0 (key, "spotlight-swipe-enabled") == 0)
        sync_spotlight_swipe (self);
    else if (g_strcmp0 (key, "toggle-spotlight") == 0)
        sync_shortcut (self, self->spotlight_shortcut_label, "toggle-spotlight");
    else if (g_strcmp0 (key, "toggle-clipboard") == 0)
        sync_shortcut (self, self->clipboard_shortcut_label, "toggle-clipboard");
}

/* "gnome-control-center turtle clipboard" (Spotlight's Clipboard Settings…)
 * scrolls to the clipboard history. */
static gboolean
show_clipboard_idle (gpointer data)
{
    CcTurtlePanel *self = CC_TURTLE_PANEL (data);

    if (gtk_widget_get_visible (GTK_WIDGET (self->clipboard_group)))
        gtk_widget_grab_focus (GTK_WIDGET (self->clipboard_enabled_row));
    return G_SOURCE_REMOVE;
}

/* Legacy "gnome-control-center turtle extensions" redirect. */
static gboolean
show_extensions_idle (gpointer data)
{
    CcTurtlePanel *self = CC_TURTLE_PANEL (data);
    GtkRoot *root = gtk_widget_get_root (GTK_WIDGET (self));

    if (CC_IS_WINDOW (root))
        cc_window_set_active_panel_from_id (CC_WINDOW (root), "extensions", NULL, NULL);
    return G_SOURCE_REMOVE;
}

static void
cc_turtle_panel_set_property (GObject *object, guint prop_id, const GValue *value, GParamSpec *pspec)
{
    CcTurtlePanel *self = CC_TURTLE_PANEL (object);

    switch (prop_id) {
    case PROP_PARAMETERS: {
        GVariant *parameters = g_value_get_variant (value);
        if (parameters != NULL && g_variant_n_children (parameters) > 0) {
            g_autoptr(GVariant) first = g_variant_get_child_value (parameters, 0);
            g_autoptr(GVariant) inner = g_variant_get_variant (first);
            if (g_variant_is_of_type (inner, G_VARIANT_TYPE_STRING) &&
                g_strcmp0 (g_variant_get_string (inner, NULL), "clipboard") == 0) {
                g_idle_add_full (G_PRIORITY_DEFAULT_IDLE, show_clipboard_idle,
                                 g_object_ref (self), g_object_unref);
            } else if (g_variant_is_of_type (inner, G_VARIANT_TYPE_STRING) &&
                       g_strcmp0 (g_variant_get_string (inner, NULL), "extensions") == 0) {
                g_idle_add_full (G_PRIORITY_DEFAULT_IDLE, show_extensions_idle,
                                 g_object_ref (self), g_object_unref);
            }
        }
        break;
    }

    default:
        G_OBJECT_WARN_INVALID_PROPERTY_ID (object, prop_id, pspec);
    }
}

static void
cc_turtle_panel_finalize (GObject *object)
{
    CcTurtlePanel *self = CC_TURTLE_PANEL (object);

    g_clear_object (&self->settings);
    g_clear_object (&self->clipboard_settings);
    g_clear_object (&self->interface_settings);
    g_clear_object (&self->mutter_settings);
    g_clear_object (&self->app_switcher_settings);
    g_clear_object (&self->wm_keybindings_settings);
    g_clear_object (&self->session_settings);

    G_OBJECT_CLASS (cc_turtle_panel_parent_class)->finalize (object);
}

static void
cc_turtle_panel_class_init (CcTurtlePanelClass *klass)
{
    GObjectClass *object_class = G_OBJECT_CLASS (klass);
    GtkWidgetClass *widget_class = GTK_WIDGET_CLASS (klass);

    object_class->finalize = cc_turtle_panel_finalize;
    object_class->set_property = cc_turtle_panel_set_property;

    g_object_class_override_property (object_class, PROP_PARAMETERS, "parameters");

    gtk_widget_class_set_template_from_resource (widget_class,
                                                 "/org/gnome/control-center/turtle/cc-turtle-panel.ui");

    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, page);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_hide_mode_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_reveal_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_reveal_adjustment);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_click_action_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_scroll_workspaces_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_show_apps_button_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, quick_workspace_scroll_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_drop_minimize_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_icon_size_scale);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_icon_size_label);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_icon_size_adjustment);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, panel_hide_mode_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, panel_fullscreen_reveal_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, panel_edge_reveal_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, panel_transparent_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, hot_corner_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, edge_tiling_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, app_switcher_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, save_restore_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, spotlight_swipe_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, spotlight_shortcut_label);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, clipboard_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, clipboard_enabled_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, clipboard_images_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, clipboard_max_items_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, clipboard_persist_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, clipboard_shortcut_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, clipboard_shortcut_label);

    gtk_widget_class_bind_template_callback (widget_class, on_dock_hide_mode_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_dock_reveal_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_dock_click_action_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_dock_icon_size_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_panel_hide_mode_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_panel_fullscreen_reveal_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_panel_edge_reveal_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_app_switcher_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_spotlight_swipe_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_shortcut_row_activated);
}

static void
cc_turtle_panel_init (CcTurtlePanel *self)
{
    GSettingsSchemaSource *source;
    g_autoptr(GSettingsSchema) schema = NULL;

    g_resources_register (cc_turtle_get_resource ());
    gtk_widget_init_template (GTK_WIDGET (self));

    /* Windows group (stock GNOME settings). */
    self->interface_settings = g_settings_new ("org.gnome.desktop.interface");
    g_settings_bind (self->interface_settings, "enable-hot-corners",
                     self->hot_corner_row, "active",
                     G_SETTINGS_BIND_DEFAULT);

    self->mutter_settings = g_settings_new ("org.gnome.mutter");
    g_settings_bind (self->mutter_settings, "edge-tiling",
                     self->edge_tiling_row, "active",
                     G_SETTINGS_BIND_DEFAULT);

    self->app_switcher_settings = g_settings_new ("org.gnome.shell.app-switcher");
    self->wm_keybindings_settings = g_settings_new ("org.gnome.desktop.wm.keybindings");
    g_signal_connect_object (self->app_switcher_settings, "changed::current-workspace-only",
                             G_CALLBACK (sync_app_switcher), self, G_CONNECT_SWAPPED);
    g_signal_connect_object (self->wm_keybindings_settings, "changed::switch-applications",
                             G_CALLBACK (sync_app_switcher_subtitle), self, G_CONNECT_SWAPPED);
    sync_app_switcher (self);

    self->session_settings = g_settings_new ("org.gnome.desktop.session");
    g_settings_bind (self->session_settings, "save-restore",
                     self->save_restore_row, "active",
                     G_SETTINGS_BIND_DEFAULT);
    check_session_supports_save_restore (self);

    source = g_settings_schema_source_get_default ();
    if (source != NULL)
        schema = g_settings_schema_source_lookup (source, TURTLE_SCHEMA, TRUE);

    if (schema == NULL) {
        g_warning ("Missing GSettings schema %s; Turtle Shell controls disabled", TURTLE_SCHEMA);
        return;
    }

    self->settings = g_settings_new (TURTLE_SCHEMA);

    sync_dock_hide_mode (self);
    sync_dock_reveal (self);
    sync_dock_click_action (self);
    sync_icon_size (self);
    sync_panel_controls (self);
    sync_spotlight_swipe (self);
    sync_shortcut (self, self->spotlight_shortcut_label, "toggle-spotlight");

    gtk_widget_set_visible (GTK_WIDGET (self->dock_click_action_row),
                            has_key (self->settings, "dock-click-action"));
    if (has_key (self->settings, "dock-scroll-workspaces"))
        g_settings_bind (self->settings, "dock-scroll-workspaces",
                         self->dock_scroll_workspaces_row, "active",
                         G_SETTINGS_BIND_DEFAULT);
    else
        gtk_widget_set_visible (GTK_WIDGET (self->dock_scroll_workspaces_row), FALSE);

    if (has_key (self->settings, "dock-show-apps-button"))
        g_settings_bind (self->settings, "dock-show-apps-button",
                         self->dock_show_apps_button_row, "active",
                         G_SETTINGS_BIND_DEFAULT);
    else
        gtk_widget_set_visible (GTK_WIDGET (self->dock_show_apps_button_row), FALSE);

    if (has_key (self->settings, "dock-drop-minimize"))
        g_settings_bind (self->settings, "dock-drop-minimize",
                         self->dock_drop_minimize_row, "active",
                         G_SETTINGS_BIND_DEFAULT);
    else
        gtk_widget_set_visible (GTK_WIDGET (self->dock_drop_minimize_row), FALSE);

    if (has_key (self->settings, "quick-workspace-scroll"))
        g_settings_bind (self->settings, "quick-workspace-scroll",
                         self->quick_workspace_scroll_row, "active",
                         G_SETTINGS_BIND_DEFAULT);
    else
        gtk_widget_set_visible (GTK_WIDGET (self->quick_workspace_scroll_row), FALSE);

    g_settings_bind (self->settings, "panel-transparent",
                     self->panel_transparent_row, "active",
                     G_SETTINGS_BIND_DEFAULT);

    g_signal_connect_object (self->settings, "changed",
                             G_CALLBACK (on_setting_changed), self, 0);

    setup_clipboard (self);

    /* Picture-in-Picture development settings (a subpage). */
    {
        AdwPreferencesGroup *pip_group = cc_turtle_pip_group_new (CC_PANEL (self));

        if (pip_group != NULL)
            adw_preferences_page_add (self->page, pip_group);
    }
}
