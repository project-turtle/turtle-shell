/* cc-turtle-spotlight-panel.c
 *
 * Spotlight panel: Spotlight's keyboard shortcut and a Features group
 * containing expandable groups for Search (Calculator, Settings Pages,
 * System Actions, Shell Actions), App Grid (Recent Apps, Include Dock Apps),
 * and Clipboard History (toggleable expander).
 * Spotlight's three-finger swipe down is on the Touchpad page
 * (cc-mouse-panel.c).
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-spotlight-panel.h"
#include "cc-turtle-resources.h"
#include "shell/cc-window.h"

#include <glib/gi18n.h>

#define TURTLE_SCHEMA "org.gnome.shell.turtle"
#define TURTLE_CLIPBOARD_SCHEMA "org.gnome.shell.turtle.clipboard"

enum {
    PROP_0,
    PROP_PARAMETERS,
};

struct _CcTurtleSpotlightPanel {
    CcPanel parent_instance;

    GSettings *settings;
    GSettings *clipboard_settings;

    AdwPreferencesPage *page;

    GtkShortcutLabel *spotlight_shortcut_label;

    AdwPreferencesGroup *features_group;
    AdwExpanderRow *search_expander_row;
    AdwExpanderRow *app_grid_expander_row;

    AdwSwitchRow *calculator_row;
    AdwSwitchRow *search_settings_row;
    AdwSwitchRow *search_system_row;
    AdwSwitchRow *search_shell_row;

    AdwSwitchRow *recent_apps_row;
    AdwSwitchRow *recent_dock_apps_row;

    AdwExpanderRow *clipboard_enabled_row;
    AdwSwitchRow *clipboard_images_row;
    AdwSpinRow *clipboard_max_items_row;
    AdwSpinRow *clipboard_max_memory_row;
    AdwSwitchRow *clipboard_persist_row;
    AdwActionRow *clipboard_shortcut_row;
    GtkShortcutLabel *clipboard_shortcut_label;
};

CC_PANEL_REGISTER (CcTurtleSpotlightPanel, cc_turtle_spotlight_panel)

static gboolean
has_key (GSettings *settings, const char *key)
{
    g_autoptr(GSettingsSchema) schema = NULL;

    if (settings == NULL)
        return FALSE;
    g_object_get (settings, "settings-schema", &schema, NULL);
    return schema != NULL && g_settings_schema_has_key (schema, key);
}

/* ---- Shortcuts ---------------------------------------------------------- */

static void
sync_shortcut (CcTurtleSpotlightPanel *self, GtkShortcutLabel *label, const char *key)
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
on_shortcut_row_activated (CcTurtleSpotlightPanel *self)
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

static void
on_setting_changed (GSettings *settings, const char *key, CcTurtleSpotlightPanel *self)
{
    if (g_strcmp0 (key, "toggle-spotlight") == 0)
        sync_shortcut (self, self->spotlight_shortcut_label, "toggle-spotlight");
    else if (g_strcmp0 (key, "toggle-clipboard") == 0)
        sync_shortcut (self, self->clipboard_shortcut_label, "toggle-clipboard");
}

/* ---- Clipboard History -------------------------------------------------- */

/* The memory limit reads "100 MB"; typing "250" or "250 MB" works. */
static gboolean
on_memory_output (AdwSpinRow *row)
{
    g_autofree char *text =
        g_strdup_printf (_("%d MB"), (int) adw_spin_row_get_value (row));

    gtk_editable_set_text (GTK_EDITABLE (row), text);
    return TRUE;
}

static int
on_memory_input (AdwSpinRow *row, double *new_value)
{
    const char *text = gtk_editable_get_text (GTK_EDITABLE (row));
    char *end = NULL;
    double value = g_ascii_strtod (text, &end);

    if (end == text)
        return GTK_INPUT_ERROR;
    *new_value = value;
    return TRUE;
}

static gboolean
bind_search_toggle (CcTurtleSpotlightPanel *self, const char *key, AdwSwitchRow *row)
{
    if (has_key (self->settings, key)) {
        g_settings_bind (self->settings, key, row, "active", G_SETTINGS_BIND_DEFAULT);
        return TRUE;
    }
    gtk_widget_set_visible (GTK_WIDGET (row), FALSE);
    return FALSE;
}

static gboolean
setup_clipboard (CcTurtleSpotlightPanel *self)
{
    GSettingsSchemaSource *source = g_settings_schema_source_get_default ();
    g_autoptr(GSettingsSchema) schema = NULL;

    if (source != NULL)
        schema = g_settings_schema_source_lookup (source, TURTLE_CLIPBOARD_SCHEMA, TRUE);
    if (schema == NULL) {
        gtk_widget_set_visible (GTK_WIDGET (self->clipboard_enabled_row), FALSE);
        return FALSE;
    }

    self->clipboard_settings = g_settings_new (TURTLE_CLIPBOARD_SCHEMA);
    /* The expander's switch: off collapses and disables its rows. */
    g_settings_bind (self->clipboard_settings, "enabled",
                     self->clipboard_enabled_row, "enable-expansion",
                     G_SETTINGS_BIND_DEFAULT);
    adw_expander_row_set_expanded (self->clipboard_enabled_row, FALSE);
    g_settings_bind (self->clipboard_settings, "save-images",
                     self->clipboard_images_row, "active",
                     G_SETTINGS_BIND_DEFAULT);
    g_settings_bind (self->clipboard_settings, "max-items",
                     self->clipboard_max_items_row, "value",
                     G_SETTINGS_BIND_DEFAULT);
    if (has_key (self->clipboard_settings, "max-memory"))
        g_settings_bind (self->clipboard_settings, "max-memory",
                         self->clipboard_max_memory_row, "value",
                         G_SETTINGS_BIND_DEFAULT);
    else
        gtk_widget_set_visible (GTK_WIDGET (self->clipboard_max_memory_row), FALSE);
    g_settings_bind (self->clipboard_settings, "persist",
                     self->clipboard_persist_row, "active",
                     G_SETTINGS_BIND_DEFAULT);

    sync_shortcut (self, self->clipboard_shortcut_label, "toggle-clipboard");
    return TRUE;
}

/* "gnome-control-center spotlight <clipboard|search|app-grid>" expands and
 * focuses the matching Features expander row. */
typedef struct {
    CcTurtleSpotlightPanel *panel;
    AdwExpanderRow *row;
} ExpandIdleData;

static void
expand_idle_data_free (gpointer data)
{
    ExpandIdleData *d = data;

    g_object_unref (d->panel);
    g_free (d);
}

static gboolean
expand_row_idle (gpointer data)
{
    ExpandIdleData *d = data;

    if (gtk_widget_get_visible (GTK_WIDGET (d->row))) {
        if (!adw_expander_row_get_show_enable_switch (d->row) ||
            adw_expander_row_get_enable_expansion (d->row))
            adw_expander_row_set_expanded (d->row, TRUE);
        gtk_widget_grab_focus (GTK_WIDGET (d->row));
    }
    return G_SOURCE_REMOVE;
}

static void
schedule_expand (CcTurtleSpotlightPanel *self, AdwExpanderRow *row)
{
    ExpandIdleData *d = g_new0 (ExpandIdleData, 1);

    d->panel = g_object_ref (self);
    d->row = row;
    g_idle_add_full (G_PRIORITY_DEFAULT_IDLE, expand_row_idle, d, expand_idle_data_free);
}

static void
cc_turtle_spotlight_panel_set_property (GObject *object, guint prop_id, const GValue *value, GParamSpec *pspec)
{
    CcTurtleSpotlightPanel *self = CC_TURTLE_SPOTLIGHT_PANEL (object);

    switch (prop_id) {
    case PROP_PARAMETERS: {
        GVariant *parameters = g_value_get_variant (value);
        if (parameters != NULL && g_variant_n_children (parameters) > 0) {
            g_autoptr(GVariant) first = g_variant_get_child_value (parameters, 0);
            g_autoptr(GVariant) inner = g_variant_get_variant (first);
            if (g_variant_is_of_type (inner, G_VARIANT_TYPE_STRING)) {
                const char *arg = g_variant_get_string (inner, NULL);
                if (g_strcmp0 (arg, "clipboard") == 0)
                    schedule_expand (self, self->clipboard_enabled_row);
                else if (g_strcmp0 (arg, "search") == 0)
                    schedule_expand (self, self->search_expander_row);
                else if (g_strcmp0 (arg, "app-grid") == 0)
                    schedule_expand (self, self->app_grid_expander_row);
            }
        }
        break;
    }

    default:
        G_OBJECT_WARN_INVALID_PROPERTY_ID (object, prop_id, pspec);
    }
}

static void
cc_turtle_spotlight_panel_finalize (GObject *object)
{
    CcTurtleSpotlightPanel *self = CC_TURTLE_SPOTLIGHT_PANEL (object);

    g_clear_object (&self->settings);
    g_clear_object (&self->clipboard_settings);

    G_OBJECT_CLASS (cc_turtle_spotlight_panel_parent_class)->finalize (object);
}

static void
cc_turtle_spotlight_panel_class_init (CcTurtleSpotlightPanelClass *klass)
{
    GObjectClass *object_class = G_OBJECT_CLASS (klass);
    GtkWidgetClass *widget_class = GTK_WIDGET_CLASS (klass);

    object_class->finalize = cc_turtle_spotlight_panel_finalize;
    object_class->set_property = cc_turtle_spotlight_panel_set_property;

    g_object_class_override_property (object_class, PROP_PARAMETERS, "parameters");

    gtk_widget_class_set_template_from_resource (widget_class,
                                                 "/org/gnome/control-center/turtle/cc-turtle-spotlight-panel.ui");

    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, page);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, spotlight_shortcut_label);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, features_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, search_expander_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, app_grid_expander_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, calculator_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, search_settings_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, search_system_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, search_shell_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, recent_apps_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, recent_dock_apps_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, clipboard_enabled_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, clipboard_images_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, clipboard_max_items_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, clipboard_max_memory_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, clipboard_persist_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, clipboard_shortcut_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, clipboard_shortcut_label);

    gtk_widget_class_bind_template_callback (widget_class, on_shortcut_row_activated);
    gtk_widget_class_bind_template_callback (widget_class, on_memory_input);
    gtk_widget_class_bind_template_callback (widget_class, on_memory_output);
}

static void
cc_turtle_spotlight_panel_init (CcTurtleSpotlightPanel *self)
{
    GSettingsSchemaSource *source;
    g_autoptr(GSettingsSchema) schema = NULL;
    gboolean has_search = FALSE;
    gboolean has_app_grid = FALSE;
    gboolean has_clipboard = FALSE;

    g_resources_register (cc_turtle_get_resource ());
    gtk_widget_init_template (GTK_WIDGET (self));

    source = g_settings_schema_source_get_default ();
    if (source != NULL)
        schema = g_settings_schema_source_lookup (source, TURTLE_SCHEMA, TRUE);

    if (schema != NULL) {
        self->settings = g_settings_new (TURTLE_SCHEMA);
        g_signal_connect_object (self->settings, "changed",
                                 G_CALLBACK (on_setting_changed), self, 0);
    } else {
        g_warning ("Missing GSettings schema %s; Spotlight shortcut hidden", TURTLE_SCHEMA);
    }
    sync_shortcut (self, self->spotlight_shortcut_label, "toggle-spotlight");

    /* Search toggles (hidden individually for older Turtle Shell). */
    has_search |= bind_search_toggle (self, "spotlight-calculator", self->calculator_row);
    has_search |= bind_search_toggle (self, "spotlight-search-settings", self->search_settings_row);
    has_search |= bind_search_toggle (self, "spotlight-search-system-actions", self->search_system_row);
    has_search |= bind_search_toggle (self, "spotlight-search-shell-actions", self->search_shell_row);
    gtk_widget_set_visible (GTK_WIDGET (self->search_expander_row), has_search);

    if (has_key (self->settings, "spotlight-recent-apps") &&
        has_key (self->settings, "spotlight-recent-dock-apps")) {
        g_settings_bind (self->settings, "spotlight-recent-apps",
                         self->recent_apps_row, "active",
                         G_SETTINGS_BIND_DEFAULT);
        g_settings_bind (self->settings, "spotlight-recent-dock-apps",
                         self->recent_dock_apps_row, "active",
                         G_SETTINGS_BIND_DEFAULT);
        /* (no effect without the row of recent apps: hidden) */
        g_object_bind_property (self->recent_apps_row, "active",
                                self->recent_dock_apps_row, "visible",
                                G_BINDING_SYNC_CREATE);
        has_app_grid = TRUE;
    }
    gtk_widget_set_visible (GTK_WIDGET (self->app_grid_expander_row), has_app_grid);

    has_clipboard = setup_clipboard (self);
    gtk_widget_set_visible (GTK_WIDGET (self->features_group),
                            has_search || has_app_grid || has_clipboard);
}
