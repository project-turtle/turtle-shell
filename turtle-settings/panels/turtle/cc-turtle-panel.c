/* cc-turtle-panel.c
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-panel.h"
#include "cc-turtle-resources.h"
#include "shell/cc-window.h"

#include <glib/gi18n.h>

#define TURTLE_SCHEMA "org.gnome.shell.turtle"
#define TURTLE_BLUR_SCHEMA "org.gnome.shell.turtle.blur"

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
    GSettings *blur_settings;
    gboolean updating;

    AdwPreferencesPage *page;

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

/* ---- Blur (development settings, org.gnome.shell.turtle.blur) ---------- */

static gboolean
int_get_mapping (GValue *value, GVariant *variant, gpointer user_data)
{
    g_value_set_double (value, g_variant_get_int32 (variant));
    return TRUE;
}

static GVariant *
int_set_mapping (const GValue *value, const GVariantType *type, gpointer user_data)
{
    return g_variant_new_int32 ((gint32) (g_value_get_double (value) + 0.5));
}

static gboolean
color_get_mapping (GValue *value, GVariant *variant, gpointer user_data)
{
    GdkRGBA rgba;

    if (!gdk_rgba_parse (&rgba, g_variant_get_string (variant, NULL)))
        rgba = (GdkRGBA) { 0, 0, 0, 1 };
    rgba.alpha = 1;
    g_value_set_boxed (value, &rgba);
    return TRUE;
}

static GVariant *
color_set_mapping (const GValue *value, const GVariantType *type, gpointer user_data)
{
    const GdkRGBA *rgba = g_value_get_boxed (value);
    g_autofree char *hex = NULL;

    if (rgba == NULL)
        return NULL;
    hex = g_strdup_printf ("#%02x%02x%02x",
                           (int) (CLAMP (rgba->red, 0, 1) * 255 + 0.5),
                           (int) (CLAMP (rgba->green, 0, 1) * 255 + 0.5),
                           (int) (CLAMP (rgba->blue, 0, 1) * 255 + 0.5));
    return g_variant_new_string (hex);
}

/* Rows that only matter while @switch_key is on are dimmed when it's off. */
static void
bind_sensitive (CcTurtlePanel *self, GtkWidget *row, const char *switch_key)
{
    if (switch_key != NULL)
        g_settings_bind (self->blur_settings, switch_key, row, "sensitive", G_SETTINGS_BIND_GET);
}

static void
add_blur_switch (CcTurtlePanel *self, AdwPreferencesGroup *group,
                 const char *key, const char *title, const char *subtitle)
{
    GtkWidget *row = adw_switch_row_new ();

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    if (subtitle)
        adw_action_row_set_subtitle (ADW_ACTION_ROW (row), subtitle);
    g_settings_bind (self->blur_settings, key, row, "active", G_SETTINGS_BIND_DEFAULT);
    adw_preferences_group_add (group, row);
}

static void
add_blur_scale (CcTurtlePanel *self, AdwPreferencesGroup *group,
                const char *key, const char *title, const char *switch_key,
                double lower, double upper, double step, int digits)
{
    GtkWidget *row = adw_action_row_new ();
    GtkAdjustment *adjustment = gtk_adjustment_new (lower, lower, upper, step, step * 10, 0);
    GtkWidget *scale = gtk_scale_new (GTK_ORIENTATION_HORIZONTAL, adjustment);

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    gtk_scale_set_digits (GTK_SCALE (scale), digits);
    gtk_scale_set_draw_value (GTK_SCALE (scale), TRUE);
    gtk_scale_set_value_pos (GTK_SCALE (scale), GTK_POS_LEFT);
    gtk_range_set_round_digits (GTK_RANGE (scale), digits);
    gtk_widget_set_size_request (scale, 240, -1);
    gtk_widget_set_valign (scale, GTK_ALIGN_CENTER);
    adw_action_row_add_suffix (ADW_ACTION_ROW (row), scale);

    if (digits == 0) {
        g_settings_bind_with_mapping (self->blur_settings, key, adjustment, "value",
                                      G_SETTINGS_BIND_DEFAULT,
                                      int_get_mapping, int_set_mapping, NULL, NULL);
    } else {
        g_settings_bind (self->blur_settings, key, adjustment, "value", G_SETTINGS_BIND_DEFAULT);
    }
    bind_sensitive (self, row, switch_key);
    adw_preferences_group_add (group, row);
}

static void
add_blur_color (CcTurtlePanel *self, AdwPreferencesGroup *group,
                const char *key, const char *title, const char *switch_key)
{
    GtkWidget *row = adw_action_row_new ();
    GtkColorDialog *dialog = gtk_color_dialog_new ();
    GtkWidget *button;

    gtk_color_dialog_set_with_alpha (dialog, FALSE);
    button = gtk_color_dialog_button_new (dialog);
    gtk_widget_set_valign (button, GTK_ALIGN_CENTER);
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    adw_action_row_add_suffix (ADW_ACTION_ROW (row), button);
    adw_action_row_set_activatable_widget (ADW_ACTION_ROW (row), button);

    g_settings_bind_with_mapping (self->blur_settings, key, button, "rgba",
                                  G_SETTINGS_BIND_DEFAULT,
                                  color_get_mapping, color_set_mapping, NULL, NULL);
    bind_sensitive (self, row, switch_key);
    adw_preferences_group_add (group, row);
}

static AdwPreferencesGroup *
add_blur_group (CcTurtlePanel *self, const char *prefix, const char *title,
                const char *description)
{
    AdwPreferencesGroup *group = ADW_PREFERENCES_GROUP (adw_preferences_group_new ());
    g_autofree char *blur = g_strdup_printf ("%s-blur", prefix);
    g_autofree char *radius = g_strdup_printf ("%s-blur-radius", prefix);
    g_autofree char *color = g_strdup_printf ("%s-background-color", prefix);
    g_autofree char *opacity = g_strdup_printf ("%s-background-opacity", prefix);

    adw_preferences_group_set_title (group, title);
    adw_preferences_group_set_description (group, description);

    add_blur_switch (self, group, blur, _("Blur"), NULL);
    add_blur_scale (self, group, radius, _("Blur Radius"), blur, 0, 100, 1, 0);
    add_blur_color (self, group, color, _("Background Color"), NULL);
    add_blur_scale (self, group, opacity, _("Background Opacity"), NULL, 0, 1, 0.01, 2);

    adw_preferences_page_add (self->page, group);
    return group;
}

static void
on_blur_reset_clicked (CcTurtlePanel *self)
{
    g_autoptr(GSettingsSchema) schema = NULL;
    g_auto(GStrv) keys = NULL;

    g_object_get (self->blur_settings, "settings-schema", &schema, NULL);
    keys = g_settings_schema_list_keys (schema);
    for (guint i = 0; keys[i] != NULL; i++)
        g_settings_reset (self->blur_settings, keys[i]);
}

static void
setup_blur (CcTurtlePanel *self)
{
    GSettingsSchemaSource *source = g_settings_schema_source_get_default ();
    g_autoptr(GSettingsSchema) schema = NULL;
    AdwPreferencesGroup *group;
    GtkWidget *reset;

    if (source != NULL)
        schema = g_settings_schema_source_lookup (source, TURTLE_BLUR_SCHEMA, TRUE);
    if (schema == NULL)
        return;

    self->blur_settings = g_settings_new (TURTLE_BLUR_SCHEMA);

    group = add_blur_group (self, "dock", _("Dock Blur"),
                            _("Development settings for tuning the blur"));
    reset = gtk_button_new_with_mnemonic (_("_Restore Defaults"));
    gtk_widget_add_css_class (reset, "flat");
    g_signal_connect_object (reset, "clicked", G_CALLBACK (on_blur_reset_clicked),
                             self, G_CONNECT_SWAPPED);
    adw_preferences_group_set_header_suffix (group, reset);

    add_blur_switch (self, group, "dock-border", _("Border"), NULL);
    add_blur_color (self, group, "dock-border-color", _("Border Color"), "dock-border");
    add_blur_scale (self, group, "dock-border-opacity", _("Border Opacity"), "dock-border",
                    0, 1, 0.01, 2);
    add_blur_scale (self, group, "dock-border-width", _("Border Width"), "dock-border",
                    1, 4, 1, 0);
    add_blur_switch (self, group, "dock-shadow", _("Drop Shadow"), NULL);
    add_blur_scale (self, group, "dock-shadow-opacity", _("Shadow Opacity"), "dock-shadow",
                    0, 1, 0.01, 2);
    add_blur_scale (self, group, "dock-shadow-size", _("Shadow Size"), "dock-shadow",
                    0, 64, 1, 0);

    add_blur_group (self, "overview", _("Overview Blur"),
                    _("The wallpaper behind the workspaces"));
    add_blur_group (self, "popups", _("Popup Blur"),
                    _("Menus, quick settings, notifications, Spotlight, dialogs, "
                      "the window drop strip, and folder popups"));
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
    g_clear_object (&self->blur_settings);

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

    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, page);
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

    setup_blur (self);
}
