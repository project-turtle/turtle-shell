/* cc-turtle-panel.c
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-panel.h"
#include "cc-turtle-extensions-page.h"
#include "cc-turtle-resources.h"
#include "shell/cc-window.h"

#include <glib/gi18n.h>

#define TURTLE_SCHEMA "org.gnome.shell.turtle"
#define TURTLE_BLUR_SCHEMA "org.gnome.shell.turtle.blur"
#define TURTLE_TINT_SCHEMA "org.gnome.shell.turtle.tint"
#define TURTLE_CLIPBOARD_SCHEMA "org.gnome.shell.turtle.clipboard"

enum {
    PROP_0,
    PROP_PARAMETERS,
};

static const char *const TINT_INTENSITIES[] = {
    "monochrome",
    "neutral",
    "soft",
    "bright",
    "bold",
};

static const char *const TINT_INTENSITY_LABELS[] = {
    "Monochrome",
    "Neutral",
    "Soft",
    "Bright",
    "Bold",
    NULL,
};

static const char *const DOCK_HIDE_MODES[] = {
    "dodge-windows",
    "always-hide",
};

static const char *const DOCK_SENSITIVITIES[] = {
    "sensitive",
    "standard",
    "extra",
};

/* Shake to enlarge: the slider's notches, left to right. */
static const char *const SHAKE_SENSITIVITIES[] = {
    "low",
    "medium",
    "high",
};

static const char *const PANEL_HIDE_MODES[] = {
    "fullscreen",
    "fullscreen-maximized",
    "fullscreen-maximized-tiled",
};

typedef struct {
    GdkRGBA color;
    gboolean selected;
} SwatchData;

struct _CcTurtlePanel {
    CcPanel parent_instance;

    GSettings *settings;
    GSettings *blur_settings;
    GSettings *tint_settings;
    GSettings *clipboard_settings;
    gboolean updating;

    AdwPreferencesPage *page;

    GtkWidget *blur_bg_color_row;
    GtkWidget *blur_border_color_row;

    GtkWidget *tint_swatch_row;
    GtkWidget *tint_swatch_box;
    GtkWidget *tint_hue_row;
    GtkAdjustment *tint_hue_adjustment;
    GtkWidget *tint_hue_preview;
    SwatchData tint_hue_swatch;
    AdwComboRow *tint_intensity_row;
    GtkWidget *tint_border_tone_row;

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

    AdwPreferencesGroup *shake_group;
    AdwSwitchRow *shake_enabled_row;
    AdwActionRow *shake_sensitivity_row;
    GtkAdjustment *shake_sensitivity_adjustment;

    AdwPreferencesGroup *clipboard_group;
    AdwSwitchRow *clipboard_enabled_row;
    AdwSwitchRow *clipboard_images_row;
    AdwSpinRow *clipboard_max_items_row;
    AdwSwitchRow *clipboard_persist_row;
    GtkShortcutLabel *clipboard_shortcut_label;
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
sync_shortcut (CcTurtlePanel *self, GtkShortcutLabel *label, const char *key)
{
    g_autoptr(GSettingsSchema) schema = NULL;
    g_auto(GStrv) bindings = NULL;
    const char *accel;

    g_object_get (self->settings, "settings-schema", &schema, NULL);
    if (!g_settings_schema_has_key (schema, key)) {
        gtk_widget_set_visible (GTK_WIDGET (label), FALSE);
        return;
    }
    bindings = g_settings_get_strv (self->settings, key);
    accel = (bindings != NULL && bindings[0] != NULL) ? bindings[0] : "";
    gtk_shortcut_label_set_accelerator (label, accel);
}

static void
sync_spotlight_shortcut (CcTurtlePanel *self)
{
    sync_shortcut (self, self->spotlight_shortcut_label, "toggle-spotlight");
}

static void
sync_clipboard_shortcut (CcTurtlePanel *self)
{
    sync_shortcut (self, self->clipboard_shortcut_label, "toggle-clipboard");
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

/* ---- Shake to enlarge (org.gnome.shell.turtle shake-to-enlarge*) ------- */

static void
sync_shake_sensitivity_from_setting (CcTurtlePanel *self)
{
    g_autofree char *val = NULL;
    guint idx;

    if (!gtk_widget_get_visible (GTK_WIDGET (self->shake_group)))
        return;

    val = g_settings_get_string (self->settings, "shake-to-enlarge-sensitivity");
    idx = find_choice_index (SHAKE_SENSITIVITIES, G_N_ELEMENTS (SHAKE_SENSITIVITIES), val);
    if (g_strcmp0 (SHAKE_SENSITIVITIES[idx], val) != 0)
        idx = 1; /* unknown value: medium */

    self->updating = TRUE;
    gtk_adjustment_set_value (self->shake_sensitivity_adjustment, (double) idx);
    self->updating = FALSE;
}

static void
on_shake_sensitivity_changed (CcTurtlePanel *self)
{
    double value;
    guint idx;
    g_autofree char *current = NULL;

    if (self->updating || !self->settings ||
        !gtk_widget_get_visible (GTK_WIDGET (self->shake_group)))
        return;

    /* Snap to the nearest notch. */
    value = gtk_adjustment_get_value (self->shake_sensitivity_adjustment);
    idx = (guint) CLAMP ((int) (value + 0.5), 0, (int) G_N_ELEMENTS (SHAKE_SENSITIVITIES) - 1);
    if (value != (double) idx) {
        self->updating = TRUE;
        gtk_adjustment_set_value (self->shake_sensitivity_adjustment, (double) idx);
        self->updating = FALSE;
    }

    current = g_settings_get_string (self->settings, "shake-to-enlarge-sensitivity");
    if (g_strcmp0 (current, SHAKE_SENSITIVITIES[idx]) != 0)
        g_settings_set_string (self->settings, "shake-to-enlarge-sensitivity",
                               SHAKE_SENSITIVITIES[idx]);
}

static void
setup_shake (CcTurtlePanel *self, GSettingsSchema *schema)
{
    /* A shell older than this panel has no shake keys. */
    if (!g_settings_schema_has_key (schema, "shake-to-enlarge") ||
        !g_settings_schema_has_key (schema, "shake-to-enlarge-sensitivity")) {
        gtk_widget_set_visible (GTK_WIDGET (self->shake_group), FALSE);
        return;
    }

    g_settings_bind (self->settings, "shake-to-enlarge",
                     self->shake_enabled_row, "active",
                     G_SETTINGS_BIND_DEFAULT);
    /* The sensitivity only matters while it is on. */
    g_settings_bind (self->settings, "shake-to-enlarge",
                     self->shake_sensitivity_row, "sensitive",
                     G_SETTINGS_BIND_GET);
    sync_shake_sensitivity_from_setting (self);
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
bind_sensitive (GSettings *settings, GtkWidget *row, const char *switch_key)
{
    if (switch_key != NULL)
        g_settings_bind (settings, switch_key, row, "sensitive", G_SETTINGS_BIND_GET);
}

static GtkWidget *
add_settings_switch (GSettings *settings, AdwPreferencesGroup *group,
                     const char *key, const char *title, const char *subtitle,
                     const char *switch_key)
{
    GtkWidget *row = adw_switch_row_new ();

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    if (subtitle)
        adw_action_row_set_subtitle (ADW_ACTION_ROW (row), subtitle);
    g_settings_bind (settings, key, row, "active", G_SETTINGS_BIND_DEFAULT);
    bind_sensitive (settings, row, switch_key);
    adw_preferences_group_add (group, row);
    return row;
}

static GtkWidget *
add_settings_scale (GSettings *settings, AdwPreferencesGroup *group,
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
        g_settings_bind_with_mapping (settings, key, adjustment, "value",
                                      G_SETTINGS_BIND_DEFAULT,
                                      int_get_mapping, int_set_mapping, NULL, NULL);
    } else {
        g_settings_bind (settings, key, adjustment, "value", G_SETTINGS_BIND_DEFAULT);
    }
    bind_sensitive (settings, row, switch_key);
    adw_preferences_group_add (group, row);
    return row;
}

static GtkWidget *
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
    bind_sensitive (self->blur_settings, row, switch_key);
    adw_preferences_group_add (group, row);
    return row;
}

static void
sync_blur_color_sensitivity (CcTurtlePanel *self)
{
    gboolean tint_on = self->tint_settings != NULL &&
                       g_settings_get_boolean (self->tint_settings, "enabled");
    gboolean tint_border = tint_on &&
                           g_settings_get_boolean (self->tint_settings, "tint-border");
    gboolean dock_border = self->blur_settings != NULL &&
                           g_settings_get_boolean (self->blur_settings, "dock-border");

    if (self->blur_bg_color_row != NULL)
        gtk_widget_set_sensitive (self->blur_bg_color_row, !tint_on);
    if (self->blur_border_color_row != NULL)
        gtk_widget_set_sensitive (self->blur_border_color_row, dock_border && !tint_border);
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

    /* The popups look like the dock: menus, quick settings, notifications,
     * Spotlight, dialogs, the window drop strip and folder popups. */
    group = ADW_PREFERENCES_GROUP (adw_preferences_group_new ());
    adw_preferences_group_set_title (group, _("Dock and Popup Blur"));
    adw_preferences_group_set_description (group, _("Development settings for tuning the blur"));
    adw_preferences_page_add (self->page, group);
    reset = gtk_button_new_with_mnemonic (_("_Restore Defaults"));
    gtk_widget_add_css_class (reset, "flat");
    g_signal_connect_object (reset, "clicked", G_CALLBACK (on_blur_reset_clicked),
                             self, G_CONNECT_SWAPPED);
    adw_preferences_group_set_header_suffix (group, reset);

    add_settings_switch (self->blur_settings, group, "dock-blur", _("Blur"), NULL, NULL);
    add_settings_scale (self->blur_settings, group, "dock-blur-radius", _("Blur Radius"), "dock-blur",
                        0, 100, 1, 0);
    self->blur_bg_color_row = add_blur_color (self, group, "dock-background-color",
                                              _("Background Color"), NULL);
    add_settings_scale (self->blur_settings, group, "dock-background-opacity", _("Background Opacity"),
                        NULL, 0, 1, 0.01, 2);
    add_settings_switch (self->blur_settings, group, "dock-border", _("Border"), NULL, NULL);
    self->blur_border_color_row = add_blur_color (self, group, "dock-border-color",
                                                  _("Border Color"), NULL);
    add_settings_scale (self->blur_settings, group, "dock-border-opacity", _("Border Opacity"),
                        "dock-border", 0, 1, 0.01, 2);
    add_settings_scale (self->blur_settings, group, "dock-border-width", _("Border Width"),
                        "dock-border", 1, 4, 1, 0);
    add_settings_switch (self->blur_settings, group, "dock-shadow", _("Drop Shadow"), NULL, NULL);
    add_settings_scale (self->blur_settings, group, "dock-shadow-opacity", _("Shadow Opacity"),
                        "dock-shadow", 0, 1, 0.01, 2);
    add_settings_scale (self->blur_settings, group, "dock-shadow-size", _("Shadow Size"),
                        "dock-shadow", 0, 64, 1, 0);

    g_signal_connect_object (self->blur_settings, "changed::dock-border",
                             G_CALLBACK (sync_blur_color_sensitivity), self,
                             G_CONNECT_SWAPPED);
    sync_blur_color_sensitivity (self);
}

/* ---- Shell Tinting (org.gnome.shell.turtle.tint) ----------------------- */

/* Precomputed HCT (chroma 60, tone 62) sRGB stops every 30° from 0° to 360°,
 * matching js/ui/turtle/materialColor.js so the slider and preview swatch match
 * the exact HCT hue applied by the shell. */
static const double HCT_HUE_STOPS[13][3] = {
    { 0.9176, 0.4196, 0.6039 }, /*   0° */
    { 0.9373, 0.4353, 0.3373 }, /*  30° */
    { 0.8745, 0.4902, 0.0000 }, /*  60° */
    { 0.7255, 0.5686, 0.0000 }, /*  90° */
    { 0.5412, 0.6275, 0.0235 }, /* 120° */
    { 0.2275, 0.6667, 0.3373 }, /* 150° */
    { 0.0000, 0.6627, 0.5686 }, /* 180° */
    { 0.0000, 0.6471, 0.7176 }, /* 210° */
    { 0.0000, 0.6235, 0.8824 }, /* 240° */
    { 0.3922, 0.5725, 1.0000 }, /* 270° */
    { 0.6431, 0.5059, 0.9725 }, /* 300° */
    { 0.8157, 0.4510, 0.8314 }, /* 330° */
    { 0.9176, 0.4196, 0.6039 }, /* 360° */
};

static GdkRGBA
rgba_for_hct_hue (int hue_deg)
{
    int h = ((hue_deg % 360) + 360) % 360;
    double pos = h / 30.0;
    int idx = CLAMP ((int) pos, 0, 11);
    double t = pos - idx;
    GdkRGBA c;

    c.red = (float) (HCT_HUE_STOPS[idx][0] +
                     (HCT_HUE_STOPS[idx + 1][0] - HCT_HUE_STOPS[idx][0]) * t);
    c.green = (float) (HCT_HUE_STOPS[idx][1] +
                       (HCT_HUE_STOPS[idx + 1][1] - HCT_HUE_STOPS[idx][1]) * t);
    c.blue = (float) (HCT_HUE_STOPS[idx][2] +
                      (HCT_HUE_STOPS[idx + 1][2] - HCT_HUE_STOPS[idx][2]) * t);
    c.alpha = 1.0f;
    return c;
}

static void
ensure_hue_scale_css (void)
{
    static gboolean loaded = FALSE;
    GdkDisplay *display;
    g_autoptr(GtkCssProvider) provider = NULL;

    if (loaded)
        return;

    display = gdk_display_get_default ();
    if (display == NULL)
        return;

    provider = gtk_css_provider_new ();
    gtk_css_provider_load_from_string (provider,
        "scale.turtle-hue-scale trough {"
        "  min-height: 10px;"
        "  border-radius: 5px;"
        "  background-image: linear-gradient(to right,"
        "    #ea6b9a 0.0%, #ef6f56 8.3%, #df7d00 16.7%, #b99100 25.0%,"
        "    #8aa006 33.3%, #3aaa56 41.7%, #00a991 50.0%, #00a5b7 58.3%,"
        "    #009fe1 66.7%, #6492ff 75.0%, #a481f8 83.3%, #d073d4 91.7%,"
        "    #ea6b9a 100.0%);"
        "}"
        "scale.turtle-hue-scale highlight {"
        "  background: transparent;"
        "}");
    gtk_style_context_add_provider_for_display (display,
                                                GTK_STYLE_PROVIDER (provider),
                                                GTK_STYLE_PROVIDER_PRIORITY_APPLICATION);
    loaded = TRUE;
}

static void
draw_swatch (GtkDrawingArea *area, cairo_t *cr, int width, int height, gpointer user_data)
{
    const SwatchData *data = user_data;
    double cx = width / 2.0;
    double cy = height / 2.0;
    double radius = MIN (cx, cy) - 2.0;

    cairo_arc (cr, cx, cy, radius, 0, 2.0 * G_PI);
    cairo_set_source_rgba (cr, data->color.red, data->color.green, data->color.blue, 1.0);
    cairo_fill (cr);

    if (data->selected) {
        /* Crisp inner cutout + outer ring so selection reads on any swatch hue. */
        cairo_arc (cr, cx, cy, radius - 2.5, 0, 2.0 * G_PI);
        cairo_set_source_rgba (cr, 0.0, 0.0, 0.0, 0.45);
        cairo_set_line_width (cr, 2.0);
        cairo_stroke (cr);

        cairo_arc (cr, cx, cy, radius - 0.5, 0, 2.0 * G_PI);
        cairo_set_source_rgba (cr, 1.0, 1.0, 1.0, 0.95);
        cairo_set_line_width (cr, 2.5);
        cairo_stroke (cr);
    } else {
        cairo_arc (cr, cx, cy, radius - 0.5, 0, 2.0 * G_PI);
        cairo_set_source_rgba (cr, 1.0, 1.0, 1.0, 0.2);
        cairo_set_line_width (cr, 1.0);
        cairo_stroke (cr);
    }
}

static void
on_tint_swatch_clicked (GtkButton *button, CcTurtlePanel *self)
{
    int idx = GPOINTER_TO_INT (g_object_get_data (G_OBJECT (button), "seed-index"));

    if (self->tint_settings != NULL) {
        g_settings_set_string (self->tint_settings, "color-source", "wallpaper");
        g_settings_set_int (self->tint_settings, "seed-index", idx);
    }
}

static void
on_tint_hue_preview_clicked (CcTurtlePanel *self)
{
    if (self->tint_settings != NULL)
        g_settings_set_string (self->tint_settings, "color-source", "custom");
}

static void
sync_tint_hue (CcTurtlePanel *self)
{
    g_autofree char *source = NULL;
    int hue;

    if (self->tint_settings == NULL || self->tint_hue_adjustment == NULL)
        return;

    source = g_settings_get_string (self->tint_settings, "color-source");
    hue = g_settings_get_int (self->tint_settings, "custom-hue");

    self->updating = TRUE;
    gtk_adjustment_set_value (self->tint_hue_adjustment, (double) hue);
    self->updating = FALSE;

    self->tint_hue_swatch.color = rgba_for_hct_hue (hue);
    self->tint_hue_swatch.selected = (g_strcmp0 (source, "custom") == 0);
    if (self->tint_hue_preview != NULL)
        gtk_widget_queue_draw (self->tint_hue_preview);
}

static void
on_tint_hue_changed (CcTurtlePanel *self)
{
    g_autofree char *source = NULL;
    int hue;

    if (self->updating || self->tint_settings == NULL)
        return;

    hue = CLAMP ((int) (gtk_adjustment_get_value (self->tint_hue_adjustment) + 0.5), 0, 360);
    source = g_settings_get_string (self->tint_settings, "color-source");
    if (g_strcmp0 (source, "custom") != 0)
        g_settings_set_string (self->tint_settings, "color-source", "custom");
    if (g_settings_get_int (self->tint_settings, "custom-hue") != hue)
        g_settings_set_int (self->tint_settings, "custom-hue", hue);

    self->tint_hue_swatch.color = rgba_for_hct_hue (hue);
    self->tint_hue_swatch.selected = TRUE;
    if (self->tint_hue_preview != NULL)
        gtk_widget_queue_draw (self->tint_hue_preview);
}

static void
rebuild_tint_swatches (CcTurtlePanel *self)
{
    g_auto(GStrv) seeds = NULL;
    g_autofree char *source = NULL;
    gboolean is_wallpaper;
    GtkWidget *child;
    int selected;
    guint count;

    if (self->tint_swatch_box == NULL || self->tint_settings == NULL)
        return;

    while ((child = gtk_widget_get_first_child (self->tint_swatch_box)) != NULL)
        gtk_box_remove (GTK_BOX (self->tint_swatch_box), child);

    seeds = g_settings_get_strv (self->tint_settings, "extracted-seeds");
    source = g_settings_get_string (self->tint_settings, "color-source");
    is_wallpaper = (g_strcmp0 (source, "wallpaper") == 0);
    count = g_strv_length (seeds);
    selected = g_settings_get_int (self->tint_settings, "seed-index");

    if (count == 0) {
        GtkWidget *label = gtk_label_new (_("Waiting for wallpaper…"));
        gtk_widget_add_css_class (label, "dim-label");
        gtk_box_append (GTK_BOX (self->tint_swatch_box), label);
        return;
    }

    if (selected < 0 || (guint) selected >= count)
        selected = 0;

    for (guint i = 0; i < count; i++) {
        GtkWidget *btn = gtk_button_new ();
        GtkWidget *area = gtk_drawing_area_new ();
        SwatchData *data = g_new0 (SwatchData, 1);

        if (!gdk_rgba_parse (&data->color, seeds[i]))
            data->color = (GdkRGBA) { 0.26, 0.52, 0.96, 1.0 };
        data->selected = is_wallpaper && ((int) i == selected);

        gtk_drawing_area_set_content_width (GTK_DRAWING_AREA (area), 30);
        gtk_drawing_area_set_content_height (GTK_DRAWING_AREA (area), 30);
        gtk_drawing_area_set_draw_func (GTK_DRAWING_AREA (area), draw_swatch, data, g_free);

        gtk_button_set_child (GTK_BUTTON (btn), area);
        gtk_widget_add_css_class (btn, "flat");
        gtk_widget_add_css_class (btn, "circular");
        gtk_widget_set_tooltip_text (btn, seeds[i]);
        g_object_set_data (G_OBJECT (btn), "seed-index", GINT_TO_POINTER ((int) i));
        g_signal_connect (btn, "clicked", G_CALLBACK (on_tint_swatch_clicked), self);

        gtk_box_append (GTK_BOX (self->tint_swatch_box), btn);
    }
}

static void
sync_tint_intensity (CcTurtlePanel *self)
{
    g_autofree char *val = g_settings_get_string (self->tint_settings, "intensity");
    guint idx = find_choice_index (TINT_INTENSITIES, G_N_ELEMENTS (TINT_INTENSITIES), val);

    self->updating = TRUE;
    adw_combo_row_set_selected (self->tint_intensity_row, idx);
    self->updating = FALSE;
}

static void
on_tint_intensity_changed (CcTurtlePanel *self)
{
    guint idx;

    if (self->updating || self->tint_settings == NULL)
        return;

    idx = adw_combo_row_get_selected (self->tint_intensity_row);
    if (idx < G_N_ELEMENTS (TINT_INTENSITIES))
        g_settings_set_string (self->tint_settings, "intensity", TINT_INTENSITIES[idx]);
}

static void
sync_tint_sensitivity (CcTurtlePanel *self)
{
    gboolean on = g_settings_get_boolean (self->tint_settings, "enabled");
    gboolean border = on && g_settings_get_boolean (self->tint_settings, "tint-border");

    if (self->tint_border_tone_row != NULL)
        gtk_widget_set_sensitive (self->tint_border_tone_row, border);

    sync_blur_color_sensitivity (self);
}

static void
on_tint_setting_changed (GSettings *settings, const char *key, CcTurtlePanel *self)
{
    if (g_strcmp0 (key, "extracted-seeds") == 0 ||
        g_strcmp0 (key, "seed-index") == 0 ||
        g_strcmp0 (key, "color-source") == 0) {
        rebuild_tint_swatches (self);
        sync_tint_hue (self);
    } else if (g_strcmp0 (key, "custom-hue") == 0) {
        sync_tint_hue (self);
    } else if (g_strcmp0 (key, "intensity") == 0) {
        sync_tint_intensity (self);
    } else if (g_strcmp0 (key, "enabled") == 0 ||
               g_strcmp0 (key, "tint-border") == 0) {
        sync_tint_sensitivity (self);
    }
}

static void
on_tint_reset_clicked (CcTurtlePanel *self)
{
    g_autoptr(GSettingsSchema) schema = NULL;
    g_auto(GStrv) keys = NULL;

    g_object_get (self->tint_settings, "settings-schema", &schema, NULL);
    keys = g_settings_schema_list_keys (schema);
    for (guint i = 0; keys[i] != NULL; i++) {
        /* Preserve the shell-extracted wallpaper swatches on reset. */
        if (g_strcmp0 (keys[i], "extracted-seeds") == 0)
            continue;
        g_settings_reset (self->tint_settings, keys[i]);
    }
}

static void
setup_tint (CcTurtlePanel *self)
{
    GSettingsSchemaSource *source = g_settings_schema_source_get_default ();
    g_autoptr(GSettingsSchema) schema = NULL;
    AdwPreferencesGroup *group;
    AdwPreferencesGroup *tuning_group;
    GtkWidget *reset;
    GtkWidget *hue_box;
    GtkWidget *hue_scale;
    GtkWidget *hue_btn;
    GtkStringList *model;

    if (source != NULL)
        schema = g_settings_schema_source_lookup (source, TURTLE_TINT_SCHEMA, TRUE);
    if (schema == NULL)
        return;

    self->tint_settings = g_settings_new (TURTLE_TINT_SCHEMA);
    ensure_hue_scale_css ();

    /* User-facing controls: global hue (wallpaper or slider) + intensity. */
    group = ADW_PREFERENCES_GROUP (adw_preferences_group_new ());
    adw_preferences_group_set_title (group, _("Shell Color Tinting"));
    adw_preferences_group_set_description (group,
        _("Drive dock, popup, and overview colors from a Material 3 palette"));
    adw_preferences_page_add (self->page, group);

    reset = gtk_button_new_with_mnemonic (_("R_estore Defaults"));
    gtk_widget_add_css_class (reset, "flat");
    g_signal_connect_object (reset, "clicked", G_CALLBACK (on_tint_reset_clicked),
                             self, G_CONNECT_SWAPPED);
    adw_preferences_group_set_header_suffix (group, reset);

    add_settings_switch (self->tint_settings, group, "enabled",
                         _("Wallpaper Tinting"),
                         _("Replace manual blur background colors with Material 3 colors"),
                         NULL);

    /* Extracted Material You seed swatches from the active wallpaper. */
    self->tint_swatch_row = adw_action_row_new ();
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (self->tint_swatch_row),
                                   _("Wallpaper Color"));
    adw_action_row_set_subtitle (ADW_ACTION_ROW (self->tint_swatch_row),
                                 _("Pick a hue extracted from the current wallpaper"));
    self->tint_swatch_box = gtk_box_new (GTK_ORIENTATION_HORIZONTAL, 6);
    gtk_widget_set_valign (self->tint_swatch_box, GTK_ALIGN_CENTER);
    adw_action_row_add_suffix (ADW_ACTION_ROW (self->tint_swatch_row), self->tint_swatch_box);
    bind_sensitive (self->tint_settings, self->tint_swatch_row, "enabled");
    adw_preferences_group_add (group, self->tint_swatch_row);

    /* Custom global hue slider (dragging switches color-source to 'custom'). */
    self->tint_hue_row = adw_action_row_new ();
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (self->tint_hue_row),
                                   _("Custom Hue"));
    adw_action_row_set_subtitle (ADW_ACTION_ROW (self->tint_hue_row),
                                 _("Override the wallpaper color with any hue"));
    hue_box = gtk_box_new (GTK_ORIENTATION_HORIZONTAL, 8);
    gtk_widget_set_valign (hue_box, GTK_ALIGN_CENTER);

    self->tint_hue_adjustment = gtk_adjustment_new (260, 0, 360, 1, 15, 0);
    hue_scale = gtk_scale_new (GTK_ORIENTATION_HORIZONTAL, self->tint_hue_adjustment);
    gtk_scale_set_draw_value (GTK_SCALE (hue_scale), FALSE);
    gtk_range_set_round_digits (GTK_RANGE (hue_scale), 0);
    gtk_widget_set_size_request (hue_scale, 200, -1);
    gtk_widget_set_valign (hue_scale, GTK_ALIGN_CENTER);
    gtk_widget_add_css_class (hue_scale, "turtle-hue-scale");
    g_signal_connect_object (self->tint_hue_adjustment, "value-changed",
                             G_CALLBACK (on_tint_hue_changed), self, G_CONNECT_SWAPPED);

    hue_btn = gtk_button_new ();
    self->tint_hue_preview = gtk_drawing_area_new ();
    gtk_drawing_area_set_content_width (GTK_DRAWING_AREA (self->tint_hue_preview), 30);
    gtk_drawing_area_set_content_height (GTK_DRAWING_AREA (self->tint_hue_preview), 30);
    gtk_drawing_area_set_draw_func (GTK_DRAWING_AREA (self->tint_hue_preview),
                                    draw_swatch, &self->tint_hue_swatch, NULL);
    gtk_button_set_child (GTK_BUTTON (hue_btn), self->tint_hue_preview);
    gtk_widget_add_css_class (hue_btn, "flat");
    gtk_widget_add_css_class (hue_btn, "circular");
    gtk_widget_set_tooltip_text (hue_btn, _("Use custom hue"));
    g_signal_connect_object (hue_btn, "clicked",
                             G_CALLBACK (on_tint_hue_preview_clicked), self,
                             G_CONNECT_SWAPPED);

    gtk_box_append (GTK_BOX (hue_box), hue_scale);
    gtk_box_append (GTK_BOX (hue_box), hue_btn);
    adw_action_row_add_suffix (ADW_ACTION_ROW (self->tint_hue_row), hue_box);
    bind_sensitive (self->tint_settings, self->tint_hue_row, "enabled");
    adw_preferences_group_add (group, self->tint_hue_row);

    /* Android 17 intensity presets (Monochrome, Neutral, Soft, Bright, Bold). */
    self->tint_intensity_row = ADW_COMBO_ROW (adw_combo_row_new ());
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (self->tint_intensity_row),
                                   _("Intensity"));
    adw_action_row_set_subtitle (ADW_ACTION_ROW (self->tint_intensity_row),
                                 _("How strongly the global hue tints shell surfaces"));
    model = gtk_string_list_new (TINT_INTENSITY_LABELS);
    adw_combo_row_set_model (self->tint_intensity_row, G_LIST_MODEL (model));
    g_object_unref (model);
    g_signal_connect_object (self->tint_intensity_row, "notify::selected",
                             G_CALLBACK (on_tint_intensity_changed), self,
                             G_CONNECT_SWAPPED);
    bind_sensitive (self->tint_settings, GTK_WIDGET (self->tint_intensity_row), "enabled");
    adw_preferences_group_add (group, GTK_WIDGET (self->tint_intensity_row));

    /* Development tuning: separate Tone sliders for dock, popups, and overview. */
    tuning_group = ADW_PREFERENCES_GROUP (adw_preferences_group_new ());
    adw_preferences_group_set_title (tuning_group, _("Shell Tinting Tuning"));
    adw_preferences_group_set_description (tuning_group,
        _("Development settings for tuning Material 3 surface tones"));
    adw_preferences_page_add (self->page, tuning_group);

    add_settings_scale (self->tint_settings, tuning_group, "dock-tone", _("Dock Tone"),
                        "enabled", 2, 35, 1, 0);
    add_settings_scale (self->tint_settings, tuning_group, "popup-tone", _("Popup Tone"),
                        "enabled", 2, 35, 1, 0);
    add_settings_scale (self->tint_settings, tuning_group, "overview-tone", _("Overview Tone"),
                        "enabled", 0, 30, 1, 0);
    add_settings_scale (self->tint_settings, tuning_group, "overview-opacity",
                        _("Overview Opacity"), "enabled", 0.0, 1.0, 0.01, 2);
    add_settings_switch (self->tint_settings, tuning_group, "tint-border", _("Tint Border"),
                         _("Tint dock and popup borders from the palette"), "enabled");
    self->tint_border_tone_row = add_settings_scale (self->tint_settings, tuning_group,
                                                     "border-tone", _("Border Tone"),
                                                     NULL, 30, 98, 1, 0);
    add_settings_switch (self->tint_settings, tuning_group, "tint-popup-controls",
                         _("Tint Popup Controls"),
                         _("Tint translucent buttons and cards inside blurred popups"), "enabled");

    sync_tint_intensity (self);
    sync_tint_hue (self);
    rebuild_tint_swatches (self);
    sync_tint_sensitivity (self);

    g_signal_connect_object (self->tint_settings, "changed",
                             G_CALLBACK (on_tint_setting_changed), self, 0);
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
    } else if (g_strcmp0 (key, "shake-to-enlarge-sensitivity") == 0) {
        sync_shake_sensitivity_from_setting (self);
    } else if (g_strcmp0 (key, "toggle-spotlight") == 0) {
        sync_spotlight_shortcut (self);
    } else if (g_strcmp0 (key, "toggle-clipboard") == 0) {
        sync_clipboard_shortcut (self);
    }
}

/* ---- Clipboard history (org.gnome.shell.turtle.clipboard) -------------- */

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
    /* The other rows only matter while the history is on. */
    g_settings_bind (self->clipboard_settings, "enabled",
                     self->clipboard_images_row, "sensitive",
                     G_SETTINGS_BIND_GET);
    g_settings_bind (self->clipboard_settings, "enabled",
                     self->clipboard_max_items_row, "sensitive",
                     G_SETTINGS_BIND_GET);
    g_settings_bind (self->clipboard_settings, "enabled",
                     self->clipboard_persist_row, "sensitive",
                     G_SETTINGS_BIND_GET);
    sync_clipboard_shortcut (self);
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

/* ---- Extensions (Turtle Extensions subpage) ---------------------------- */

static void
show_extensions (CcTurtlePanel *self)
{
    CcTurtleExtensionsPage *page = cc_turtle_extensions_page_new ();

    cc_panel_push_subpage (CC_PANEL (self), ADW_NAVIGATION_PAGE (page));
}

static void
on_extensions_row_activated (CcTurtlePanel *self)
{
    show_extensions (self);
}

/* "gnome-control-center turtle extensions" (Manage Extensions… in Turtle
 * Shell's Edit Mode, turtle-ext settings). */
static gboolean
show_extensions_idle (gpointer data)
{
    show_extensions (CC_TURTLE_PANEL (data));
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
    g_clear_object (&self->blur_settings);
    g_clear_object (&self->tint_settings);
    g_clear_object (&self->clipboard_settings);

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
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_sensitivity_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_icon_size_scale);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_icon_size_label);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_icon_size_adjustment);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, panel_hide_mode_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, panel_edge_reveal_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, panel_transparent_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, spotlight_swipe_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, spotlight_shortcut_label);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, shake_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, shake_enabled_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, shake_sensitivity_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, shake_sensitivity_adjustment);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, clipboard_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, clipboard_enabled_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, clipboard_images_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, clipboard_max_items_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, clipboard_persist_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, clipboard_shortcut_label);

    gtk_widget_class_bind_template_callback (widget_class, on_dock_hide_mode_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_dock_sensitivity_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_dock_icon_size_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_panel_hide_mode_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_spotlight_shortcut_activated);
    gtk_widget_class_bind_template_callback (widget_class, on_shake_sensitivity_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_extensions_row_activated);

    g_type_ensure (CC_TYPE_TURTLE_EXTENSIONS_PAGE);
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

    setup_shake (self, schema);

    g_signal_connect_object (self->settings, "changed",
                             G_CALLBACK (on_setting_changed), self, 0);

    setup_clipboard (self);
    setup_blur (self);
    setup_tint (self);
}
