/* cc-turtle-spotlight-panel.c
 *
 * Spotlight panel: Spotlight's keyboard shortcut and Clipboard History.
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

    AdwPreferencesGroup *clipboard_group;
    AdwSwitchRow *clipboard_enabled_row;
    AdwSwitchRow *clipboard_images_row;
    AdwSpinRow *clipboard_max_items_row;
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

static void
sync_clipboard_visibility (CcTurtleSpotlightPanel *self)
{
    gboolean on = self->clipboard_settings != NULL &&
                  g_settings_get_boolean (self->clipboard_settings, "enabled");

    gtk_widget_set_visible (GTK_WIDGET (self->clipboard_images_row), on);
    gtk_widget_set_visible (GTK_WIDGET (self->clipboard_max_items_row), on);
    gtk_widget_set_visible (GTK_WIDGET (self->clipboard_persist_row), on);
    gtk_widget_set_visible (GTK_WIDGET (self->clipboard_shortcut_row), on);
}

static void
setup_clipboard (CcTurtleSpotlightPanel *self)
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

/* "gnome-control-center spotlight clipboard" (Spotlight's Clipboard
 * Settings…) focuses the clipboard history. */
static gboolean
show_clipboard_idle (gpointer data)
{
    CcTurtleSpotlightPanel *self = CC_TURTLE_SPOTLIGHT_PANEL (data);

    if (gtk_widget_get_visible (GTK_WIDGET (self->clipboard_group)))
        gtk_widget_grab_focus (GTK_WIDGET (self->clipboard_enabled_row));
    return G_SOURCE_REMOVE;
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
            if (g_variant_is_of_type (inner, G_VARIANT_TYPE_STRING) &&
                g_strcmp0 (g_variant_get_string (inner, NULL), "clipboard") == 0) {
                g_idle_add_full (G_PRIORITY_DEFAULT_IDLE, show_clipboard_idle,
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
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, clipboard_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, clipboard_enabled_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, clipboard_images_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, clipboard_max_items_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, clipboard_persist_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, clipboard_shortcut_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleSpotlightPanel, clipboard_shortcut_label);

    gtk_widget_class_bind_template_callback (widget_class, on_shortcut_row_activated);
}

static void
cc_turtle_spotlight_panel_init (CcTurtleSpotlightPanel *self)
{
    GSettingsSchemaSource *source;
    g_autoptr(GSettingsSchema) schema = NULL;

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

    setup_clipboard (self);
}
