/* cc-turtle-windows-panel.c
 *
 * Window Management panel (id "windows"): hot corner, edge tiling, the app switcher and workspace
 * scrolling (merged from Multitasking), Background Windows (First Click
 * Brings Forward), and Picture-in-Picture.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-windows-panel.h"
#include "cc-turtle-pip-page.h"
#include "cc-turtle-resources.h"

#include <glib/gi18n.h>

#define TURTLE_SCHEMA "org.gnome.shell.turtle"

struct _CcTurtleWindowsPanel {
    CcPanel parent_instance;

    GSettings *settings;
    GSettings *interface_settings;
    GSettings *mutter_settings;
    GSettings *app_switcher_settings;
    GSettings *wm_keybindings_settings;
    GSettings *session_settings;
    gboolean updating;

    AdwPreferencesPage *page;

    AdwSwitchRow *hot_corner_row;
    AdwSwitchRow *edge_tiling_row;
    AdwComboRow *app_switcher_row;
    AdwSwitchRow *quick_workspace_scroll_row;
    AdwSwitchRow *save_restore_row;

    AdwPreferencesGroup *background_group;
    AdwSwitchRow *first_click_row;
    AdwSwitchRow *covered_only_row;
    AdwSwitchRow *dim_row;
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

/* ---- App switcher ------------------------------------------------------- */

static void
sync_app_switcher_subtitle (CcTurtleWindowsPanel *self)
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
sync_app_switcher (CcTurtleWindowsPanel *self)
{
    gboolean current_only = g_settings_get_boolean (self->app_switcher_settings,
                                                    "current-workspace-only");

    self->updating = TRUE;
    adw_combo_row_set_selected (self->app_switcher_row, current_only ? 1 : 0);
    self->updating = FALSE;
    sync_app_switcher_subtitle (self);
}

static void
on_app_switcher_changed (CcTurtleWindowsPanel *self)
{
    if (self->updating || self->app_switcher_settings == NULL)
        return;

    g_settings_set_boolean (self->app_switcher_settings, "current-workspace-only",
                            adw_combo_row_get_selected (self->app_switcher_row) == 1);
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

/* ---- Background Windows ------------------------------------------------- */

static void
setup_background_windows (CcTurtleWindowsPanel *self)
{
    if (!has_key (self->settings, "first-click-brings-forward") ||
        !has_key (self->settings, "first-click-covered-only") ||
        !has_key (self->settings, "first-click-dim"))
        return;

    g_settings_bind (self->settings, "first-click-brings-forward",
                     self->first_click_row, "active", G_SETTINGS_BIND_DEFAULT);
    g_settings_bind (self->settings, "first-click-covered-only",
                     self->covered_only_row, "active", G_SETTINGS_BIND_DEFAULT);
    g_settings_bind (self->settings, "first-click-dim",
                     self->dim_row, "active", G_SETTINGS_BIND_DEFAULT);

    /* The two refinements only matter while the feature is on. */
    g_object_bind_property (self->first_click_row, "active",
                            self->covered_only_row, "sensitive", G_BINDING_SYNC_CREATE);
    g_object_bind_property (self->first_click_row, "active",
                            self->dim_row, "sensitive", G_BINDING_SYNC_CREATE);

    gtk_widget_set_visible (GTK_WIDGET (self->background_group), TRUE);
}

/* ---- Panel -------------------------------------------------------------- */

static void
cc_turtle_windows_panel_finalize (GObject *object)
{
    CcTurtleWindowsPanel *self = CC_TURTLE_WINDOWS_PANEL (object);

    g_clear_object (&self->settings);
    g_clear_object (&self->interface_settings);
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

    gtk_widget_class_set_template_from_resource (widget_class,
                                                 "/org/gnome/control-center/turtle/cc-turtle-windows-panel.ui");

    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, page);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, hot_corner_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, edge_tiling_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, app_switcher_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, quick_workspace_scroll_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, save_restore_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, background_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, first_click_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, covered_only_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, dim_row);

    gtk_widget_class_bind_template_callback (widget_class, on_app_switcher_changed);
}

static void
cc_turtle_windows_panel_init (CcTurtleWindowsPanel *self)
{
    GSettingsSchemaSource *source;
    g_autoptr(GSettingsSchema) schema = NULL;

    g_resources_register (cc_turtle_get_resource ());
    gtk_widget_init_template (GTK_WIDGET (self));

    /* Stock GNOME settings. */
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

    cc_turtle_pip_add_groups (self->page);
}
