/* cc-turtle-panel.c
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-panel.h"
#include "cc-turtle-resources.h"
#include "shell/cc-window.h"

#include <glib/gi18n.h>

#define TURTLE_SCHEMA "org.gnome.shell.turtle"

static const char *const DOCK_HIDE_MODES[] = {
    "dodge-windows",
    "always-hide",
};

static const char *const DOCK_SENSITIVITIES[] = {
    "sensitive",
    "standard",
    "extra",
};

static const char *const PANEL_HIDE_MODES[] = {
    "fullscreen",
    "fullscreen-maximized",
    "fullscreen-maximized-tiled",
};

struct _CcTurtlePanel {
    CcPanel parent_instance;

    GSettings *settings;
    gboolean updating;

    AdwComboRow *dock_hide_mode_row;
    AdwComboRow *dock_sensitivity_row;
    GtkScale *dock_icon_size_scale;
    GtkLabel *dock_icon_size_label;
    GtkAdjustment *dock_icon_size_adjustment;

    AdwComboRow *panel_hide_mode_row;
    AdwSwitchRow *panel_edge_reveal_row;
    AdwSwitchRow *panel_transparent_row;

    AdwSwitchRow *spotlight_swipe_row;
    GtkShortcutLabel *spotlight_shortcut_label;
};

CC_PANEL_REGISTER (CcTurtlePanel, cc_turtle_panel)

static guint
find_choice_index (const char *const *choices, gsize n_choices, const char *value)
{
    for (gsize i = 0; i < n_choices; i++) {
        if (g_strcmp0 (choices[i], value) == 0)
            return (guint) i;
    }
    return 0;
}

static void
sync_combo_from_setting (CcTurtlePanel *self, AdwComboRow *row,
                         const char *key, const char *const *choices, gsize n_choices)
{
    g_autofree char *val = g_settings_get_string (self->settings, key);
    guint idx = find_choice_index (choices, n_choices, val);

    self->updating = TRUE;
    adw_combo_row_set_selected (row, idx);
    self->updating = FALSE;
}

static void
sync_icon_size_from_setting (CcTurtlePanel *self)
{
    int size = g_settings_get_int (self->settings, "dock-icon-size");
    g_autofree char *text = g_strdup_printf ("%d px", size);

    self->updating = TRUE;
    gtk_adjustment_set_value (self->dock_icon_size_adjustment, (double) size);
    gtk_label_set_text (self->dock_icon_size_label, text);
    self->updating = FALSE;
}

static void
sync_panel_edge_reveal_sensitivity (CcTurtlePanel *self)
{
    g_autofree char *val = g_settings_get_string (self->settings, "panel-hide-mode");

    gtk_widget_set_sensitive (GTK_WIDGET (self->panel_edge_reveal_row),
                              g_strcmp0 (val, "fullscreen") != 0);
}

static void
sync_spotlight_shortcut (CcTurtlePanel *self)
{
    g_auto(GStrv) bindings = g_settings_get_strv (self->settings, "toggle-spotlight");
    const char *accel = (bindings != NULL && bindings[0] != NULL) ? bindings[0] : "";

    gtk_shortcut_label_set_accelerator (self->spotlight_shortcut_label, accel);
}

static void
on_dock_hide_mode_changed (CcTurtlePanel *self)
{
    guint idx;

    if (self->updating || !self->settings)
        return;

    idx = adw_combo_row_get_selected (self->dock_hide_mode_row);
    if (idx < G_N_ELEMENTS (DOCK_HIDE_MODES))
        g_settings_set_string (self->settings, "dock-hide-mode", DOCK_HIDE_MODES[idx]);
}

static void
on_dock_sensitivity_changed (CcTurtlePanel *self)
{
    guint idx;

    if (self->updating || !self->settings)
        return;

    idx = adw_combo_row_get_selected (self->dock_sensitivity_row);
    if (idx < G_N_ELEMENTS (DOCK_SENSITIVITIES))
        g_settings_set_string (self->settings, "dock-pressure-sensitivity", DOCK_SENSITIVITIES[idx]);
}

static void
on_dock_icon_size_changed (CcTurtlePanel *self)
{
    int size;
    g_autofree char *text = NULL;

    if (self->updating || !self->settings)
        return;

    size = (int) gtk_adjustment_get_value (self->dock_icon_size_adjustment);
    /* Snap to even pixel sizes for crisp icon rendering. */
    size = CLAMP ((size / 2) * 2, 24, 64);
    text = g_strdup_printf ("%d px", size);
    gtk_label_set_text (self->dock_icon_size_label, text);

    if (g_settings_get_int (self->settings, "dock-icon-size") != size)
        g_settings_set_int (self->settings, "dock-icon-size", size);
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
        sync_panel_edge_reveal_sensitivity (self);
    }
}

static void
on_spotlight_shortcut_activated (CcTurtlePanel *self)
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
on_setting_changed (GSettings *settings, const char *key, CcTurtlePanel *self)
{
    if (g_strcmp0 (key, "dock-hide-mode") == 0) {
        sync_combo_from_setting (self, self->dock_hide_mode_row, key,
                                 DOCK_HIDE_MODES, G_N_ELEMENTS (DOCK_HIDE_MODES));
    } else if (g_strcmp0 (key, "dock-pressure-sensitivity") == 0) {
        sync_combo_from_setting (self, self->dock_sensitivity_row, key,
                                 DOCK_SENSITIVITIES, G_N_ELEMENTS (DOCK_SENSITIVITIES));
    } else if (g_strcmp0 (key, "dock-icon-size") == 0) {
        sync_icon_size_from_setting (self);
    } else if (g_strcmp0 (key, "panel-hide-mode") == 0) {
        sync_combo_from_setting (self, self->panel_hide_mode_row, key,
                                 PANEL_HIDE_MODES, G_N_ELEMENTS (PANEL_HIDE_MODES));
        sync_panel_edge_reveal_sensitivity (self);
    } else if (g_strcmp0 (key, "toggle-spotlight") == 0) {
        sync_spotlight_shortcut (self);
    }
}

static void
cc_turtle_panel_finalize (GObject *object)
{
    CcTurtlePanel *self = CC_TURTLE_PANEL (object);

    g_clear_object (&self->settings);

    G_OBJECT_CLASS (cc_turtle_panel_parent_class)->finalize (object);
}

static void
cc_turtle_panel_class_init (CcTurtlePanelClass *klass)
{
    GObjectClass *object_class = G_OBJECT_CLASS (klass);
    GtkWidgetClass *widget_class = GTK_WIDGET_CLASS (klass);

    object_class->finalize = cc_turtle_panel_finalize;

    gtk_widget_class_set_template_from_resource (widget_class,
                                                 "/org/gnome/control-center/turtle/cc-turtle-panel.ui");

    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_hide_mode_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_sensitivity_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_icon_size_scale);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_icon_size_label);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_icon_size_adjustment);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, panel_hide_mode_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, panel_edge_reveal_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, panel_transparent_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, spotlight_swipe_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, spotlight_shortcut_label);

    gtk_widget_class_bind_template_callback (widget_class, on_dock_hide_mode_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_dock_sensitivity_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_dock_icon_size_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_panel_hide_mode_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_spotlight_shortcut_activated);
}

static void
cc_turtle_panel_init (CcTurtlePanel *self)
{
    GSettingsSchemaSource *source;
    g_autoptr(GSettingsSchema) schema = NULL;

    g_resources_register (cc_turtle_get_resource ());
    gtk_widget_init_template (GTK_WIDGET (self));

    source = g_settings_schema_source_get_default ();
    if (source != NULL)
        schema = g_settings_schema_source_lookup (source, TURTLE_SCHEMA, TRUE);

    if (schema == NULL) {
        g_warning ("Missing GSettings schema %s; Turtle Shell controls disabled", TURTLE_SCHEMA);
        gtk_widget_set_sensitive (GTK_WIDGET (self), FALSE);
        return;
    }

    self->settings = g_settings_new (TURTLE_SCHEMA);

    sync_combo_from_setting (self, self->dock_hide_mode_row, "dock-hide-mode",
                             DOCK_HIDE_MODES, G_N_ELEMENTS (DOCK_HIDE_MODES));
    sync_combo_from_setting (self, self->dock_sensitivity_row, "dock-pressure-sensitivity",
                             DOCK_SENSITIVITIES, G_N_ELEMENTS (DOCK_SENSITIVITIES));
    sync_icon_size_from_setting (self);
    sync_combo_from_setting (self, self->panel_hide_mode_row, "panel-hide-mode",
                             PANEL_HIDE_MODES, G_N_ELEMENTS (PANEL_HIDE_MODES));
    sync_panel_edge_reveal_sensitivity (self);
    sync_spotlight_shortcut (self);

    g_settings_bind (self->settings, "panel-edge-reveal",
                     self->panel_edge_reveal_row, "active",
                     G_SETTINGS_BIND_DEFAULT);
    g_settings_bind (self->settings, "panel-transparent",
                     self->panel_transparent_row, "active",
                     G_SETTINGS_BIND_DEFAULT);
    g_settings_bind (self->settings, "spotlight-swipe-enabled",
                     self->spotlight_swipe_row, "active",
                     G_SETTINGS_BIND_DEFAULT);

    g_signal_connect_object (self->settings, "changed",
                             G_CALLBACK (on_setting_changed), self, 0);
}
