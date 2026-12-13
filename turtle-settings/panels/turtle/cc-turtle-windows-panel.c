/* cc-turtle-windows-panel.c
 *
 * Window Management panel (id "windows"), in the Mouse & Touchpad picture
 * style: Clicking Background Windows (Click Through / Bring Forward / When
 * Covered, Dim Background Windows, Pause Hover Effects), Edge Tiling and
 * Reopen Windows, the App Switcher (merged from Multitasking) and Quick
 * Workspace Scroll, and Picture-in-Picture. Turtle Shell has no hot corner.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-windows-panel.h"
#include "cc-turtle-choice-row.h"
#include "cc-turtle-pip-page.h"
#include "cc-turtle-resources.h"

#include "cc-illustrated-row.h"
#include "cc-split-row.h"

#include <glib/gi18n.h>

#define TURTLE_SCHEMA "org.gnome.shell.turtle"
#define PIP_SCHEMA "org.gnome.shell.turtle.pip"
#define ASSETS "/org/gnome/control-center/turtle/assets/"

/* background-click, in the order of the pictures. */
static const char *const BACKGROUND_CLICK_MODES[] = {
    "click-through",
    "bring-forward",
    "when-covered",
};

struct _CcTurtleWindowsPanel {
    CcPanel parent_instance;

    GSettings *settings;
    GSettings *pip_settings;
    GSettings *mutter_settings;
    GSettings *app_switcher_settings;
    GSettings *wm_keybindings_settings;
    GSettings *session_settings;
    gboolean updating;

    AdwPreferencesPage *page;

    AdwPreferencesGroup *background_group;
    CcTurtleChoiceRow *background_click_row;
    CcIllustratedRow *dim_row;
    GtkSwitch *dim_switch;
    AdwSwitchRow *pause_hover_row;

    GtkSwitch *edge_tiling_switch;
    AdwSwitchRow *save_restore_row;

    AdwPreferencesGroup *app_switcher_group;
    CcSplitRow *app_switcher_row;
    AdwSwitchRow *quick_workspace_scroll_row;

    AdwPreferencesGroup *pip_group;
    GtkSwitch *pip_enabled_switch;
    AdwSwitchRow *pip_tag_along_row;
};

CC_PANEL_REGISTER (CcTurtleWindowsPanel, cc_turtle_windows_panel)

static gboolean
has_key (GSettings *settings, const char *key)
{
    g_autoptr(GSettingsSchema) schema = NULL;

    if (settings == NULL)
        return FALSE;
    g_object_get (settings, "settings-schema", &schema, NULL);
    return schema != NULL && g_settings_schema_has_key (schema, key);
}

/* ---- Clicking Background Windows ---------------------------------------- */

static void
sync_background_click (CcTurtleWindowsPanel *self)
{
    g_autofree char *mode = g_settings_get_string (self->settings, "background-click");
    guint selected = 0;

    for (guint i = 0; i < G_N_ELEMENTS (BACKGROUND_CLICK_MODES); i++) {
        if (g_strcmp0 (mode, BACKGROUND_CLICK_MODES[i]) == 0)
            selected = i;
    }

    self->updating = TRUE;
    cc_turtle_choice_row_set_selected (self->background_click_row, selected);
    self->updating = FALSE;

    /* Dimming and pausing hover only matter while clicks are held back. */
    gtk_widget_set_sensitive (GTK_WIDGET (self->dim_row), selected != 0);
    gtk_widget_set_sensitive (GTK_WIDGET (self->pause_hover_row), selected != 0);
}

static void
on_background_click_changed (CcTurtleWindowsPanel *self)
{
    guint selected;

    if (self->updating || self->settings == NULL)
        return;

    selected = cc_turtle_choice_row_get_selected (self->background_click_row);
    if (selected < G_N_ELEMENTS (BACKGROUND_CLICK_MODES))
        g_settings_set_string (self->settings, "background-click", BACKGROUND_CLICK_MODES[selected]);
}

static void
setup_background_windows (CcTurtleWindowsPanel *self)
{
    if (!has_key (self->settings, "background-click") ||
        !has_key (self->settings, "dim-background-windows") ||
        !has_key (self->settings, "pause-background-hover"))
        return;

    cc_turtle_choice_row_add_option (self->background_click_row, _("Click _Through"),
                                     _("Clicks go straight into any window"),
                                     ASSETS "click-through.svg");
    cc_turtle_choice_row_add_option (self->background_click_row, _("_Bring Forward"),
                                     _("The first click only brings a window to the front"),
                                     ASSETS "bring-forward.svg");
    cc_turtle_choice_row_add_option (self->background_click_row, _("When C_overed"),
                                     _("Only windows behind others need an extra click"),
                                     ASSETS "when-covered.svg");

    g_signal_connect_object (self->settings, "changed::background-click",
                             G_CALLBACK (sync_background_click), self, G_CONNECT_SWAPPED);
    sync_background_click (self);

    g_settings_bind (self->settings, "dim-background-windows",
                     self->dim_switch, "active", G_SETTINGS_BIND_DEFAULT);
    g_settings_bind (self->settings, "pause-background-hover",
                     self->pause_hover_row, "active", G_SETTINGS_BIND_DEFAULT);

    gtk_widget_set_visible (GTK_WIDGET (self->background_group), TRUE);
}

/* ---- App switcher ------------------------------------------------------- */

static void
sync_app_switcher_description (CcTurtleWindowsPanel *self)
{
    g_auto(GStrv) bindings = NULL;
    guint keyval = 0;
    GdkModifierType mods = 0;

    if (self->wm_keybindings_settings != NULL)
        bindings = g_settings_get_strv (self->wm_keybindings_settings, "switch-applications");

    if (bindings != NULL && bindings[0] != NULL &&
        gtk_accelerator_parse (bindings[0], &keyval, &mods)) {
        g_autofree char *label = gtk_accelerator_get_label (keyval, mods);
        g_autofree char *description = g_strdup_printf (_("Apps shown when pressing %s"), label);
        adw_preferences_group_set_description (self->app_switcher_group, description);
    } else {
        adw_preferences_group_set_description (self->app_switcher_group, NULL);
    }
}

/* ---- Reopen windows ----------------------------------------------------- */

static void
query_supports_restore_cb (GObject *source_object, GAsyncResult *result, gpointer data)
{
    g_autoptr(GVariant) value = NULL;
    g_autoptr(GError) error = NULL;
    gboolean supported = FALSE;

    value = g_dbus_connection_call_finish (G_DBUS_CONNECTION (source_object), result, &error);
    if (value != NULL) {
        g_autoptr(GVariant) unwrapped = NULL;
        g_variant_get (value, "(v)", &unwrapped);
        supported = g_variant_get_boolean (unwrapped);
    } else if (g_error_matches (error, G_IO_ERROR, G_IO_ERROR_CANCELLED)) {
        return;
    } else {
        g_debug ("Failed to query RestoreSupported: %s", error->message);
    }

    gtk_widget_set_visible (GTK_WIDGET (CC_TURTLE_WINDOWS_PANEL (data)->save_restore_row),
                            supported);
}

static void
check_session_supports_save_restore (CcTurtleWindowsPanel *self)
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

/* ---- Picture-in-Picture ------------------------------------------------- */

static void
setup_pip (CcTurtleWindowsPanel *self)
{
    if (!cc_turtle_pip_schema_exists ())
        return;

    self->pip_settings = g_settings_new (PIP_SCHEMA);
    g_settings_bind (self->pip_settings, "enabled",
                     self->pip_enabled_switch, "active", G_SETTINGS_BIND_DEFAULT);
    g_settings_bind (self->pip_settings, "all-workspaces",
                     self->pip_tag_along_row, "active", G_SETTINGS_BIND_DEFAULT);
    gtk_widget_set_visible (GTK_WIDGET (self->pip_group), TRUE);
}

static void
on_pip_advanced_activated (CcTurtleWindowsPanel *self)
{
    cc_turtle_pip_push_advanced_page (CC_PANEL (self));
}

/* ---- Panel -------------------------------------------------------------- */

static void
cc_turtle_windows_panel_finalize (GObject *object)
{
    CcTurtleWindowsPanel *self = CC_TURTLE_WINDOWS_PANEL (object);

    g_clear_object (&self->settings);
    g_clear_object (&self->pip_settings);
    g_clear_object (&self->mutter_settings);
    g_clear_object (&self->app_switcher_settings);
    g_clear_object (&self->wm_keybindings_settings);
    g_clear_object (&self->session_settings);

    G_OBJECT_CLASS (cc_turtle_windows_panel_parent_class)->finalize (object);
}

static void
cc_turtle_windows_panel_class_init (CcTurtleWindowsPanelClass *klass)
{
    GObjectClass *object_class = G_OBJECT_CLASS (klass);
    GtkWidgetClass *widget_class = GTK_WIDGET_CLASS (klass);

    object_class->finalize = cc_turtle_windows_panel_finalize;

    g_type_ensure (CC_TYPE_TURTLE_CHOICE_ROW);
    g_type_ensure (CC_TYPE_ILLUSTRATED_ROW);
    g_type_ensure (CC_TYPE_SPLIT_ROW);

    gtk_widget_class_set_template_from_resource (widget_class,
                                                 "/org/gnome/control-center/turtle/cc-turtle-windows-panel.ui");

    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, page);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, background_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, background_click_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, dim_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, dim_switch);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, pause_hover_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, edge_tiling_switch);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, save_restore_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, app_switcher_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, app_switcher_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, quick_workspace_scroll_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, pip_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, pip_enabled_switch);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, pip_tag_along_row);

    gtk_widget_class_bind_template_callback (widget_class, on_background_click_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_pip_advanced_activated);
}

static void
cc_turtle_windows_panel_init (CcTurtleWindowsPanel *self)
{
    GSettingsSchemaSource *source;
    g_autoptr(GSettingsSchema) schema = NULL;

    g_resources_register (cc_turtle_get_resource ());
    gtk_widget_init_template (GTK_WIDGET (self));

    /* Stock GNOME settings. */
    self->mutter_settings = g_settings_new ("org.gnome.mutter");
    g_settings_bind (self->mutter_settings, "edge-tiling",
                     self->edge_tiling_switch, "active",
                     G_SETTINGS_BIND_DEFAULT);

    /* All Workspaces is the split row's default option. */
    self->app_switcher_settings = g_settings_new ("org.gnome.shell.app-switcher");
    g_settings_bind (self->app_switcher_settings, "current-workspace-only",
                     self->app_switcher_row, "use-default",
                     G_SETTINGS_BIND_DEFAULT | G_SETTINGS_BIND_INVERT_BOOLEAN);
    self->wm_keybindings_settings = g_settings_new ("org.gnome.desktop.wm.keybindings");
    g_signal_connect_object (self->wm_keybindings_settings, "changed::switch-applications",
                             G_CALLBACK (sync_app_switcher_description), self, G_CONNECT_SWAPPED);
    sync_app_switcher_description (self);

    self->session_settings = g_settings_new ("org.gnome.desktop.session");
    g_settings_bind (self->session_settings, "save-restore",
                     self->save_restore_row, "active",
                     G_SETTINGS_BIND_DEFAULT);
    check_session_supports_save_restore (self);

    /* Turtle Shell settings. */
    source = g_settings_schema_source_get_default ();
    if (source != NULL)
        schema = g_settings_schema_source_lookup (source, TURTLE_SCHEMA, TRUE);

    if (schema != NULL)
        self->settings = g_settings_new (TURTLE_SCHEMA);

    if (has_key (self->settings, "quick-workspace-scroll"))
        g_settings_bind (self->settings, "quick-workspace-scroll",
                         self->quick_workspace_scroll_row, "active",
                         G_SETTINGS_BIND_DEFAULT);
    else
        gtk_widget_set_visible (GTK_WIDGET (self->quick_workspace_scroll_row), FALSE);

    setup_background_windows (self);
    setup_pip (self);
}
