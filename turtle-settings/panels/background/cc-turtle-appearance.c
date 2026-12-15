/* cc-turtle-appearance.c
 *
 * Turtle Shell appearance controls (Transparent UI, Shell Color Tinting,
 * and the Developer Tuning subpage) attached to the Appearance panel.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-appearance.h"

#include <errno.h>
#include <string.h>
#include <glib/gi18n.h>

#define TURTLE_SCHEMA "org.gnome.shell.turtle"
#define TURTLE_BLUR_SCHEMA "org.gnome.shell.turtle.blur"
#define TURTLE_TINT_SCHEMA "org.gnome.shell.turtle.tint"

/* Flatpak apps read GTK 4 user CSS from their own config folder; this
 * override makes Flatpak bind-mount ~/.config/gtk-4.0 there (read-only), so
 * they get Turtle's app colors (js/ui/turtle/appTint.js). */
#define FLATPAK_GTK4_FILESYSTEM "xdg-config/gtk-4.0"
#define FLATPAK_GTK4_FILESYSTEM_RO FLATPAK_GTK4_FILESYSTEM ":ro"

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

/* Precomputed HCT (chroma 60, tone 62) sRGB stops every 30° from 0° to 360°,
 * matching js/ui/turtle/materialColor.js. */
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

typedef struct {
    GdkRGBA color;
    gboolean selected;
} SwatchData;

typedef struct {
    CcTurtleAppearance *owner;
    GtkWidget *blur_radius_row;
    GtkWidget *blur_bg_color_row;
    GtkWidget *blur_border_color_row;
    GtkWidget *blur_border_opacity_row;
    GtkWidget *blur_border_width_row;
    GtkWidget *blur_shadow_opacity_row;
    GtkWidget *blur_shadow_size_row;
    GtkWidget *tint_tuning_group;
    GtkWidget *tint_border_tone_row;
} DevTuningWidgets;

struct _CcTurtleAppearance {
    GObject parent_instance;

    CcPanel *panel; /* weak */

    GSettings *turtle_settings;
    GSettings *blur_settings;
    GSettings *tint_settings;
    gboolean updating;

    GtkWidget *tint_swatch_row;
    GtkWidget *tint_swatch_box;
    GtkWidget *tint_hue_row;
    GtkAdjustment *tint_hue_adjustment;
    GtkWidget *tint_hue_preview;
    SwatchData tint_hue_swatch;
    AdwComboRow *tint_intensity_row;
    GtkWidget *tint_apps_row;
    GtkWidget *tint_flatpak_row;
    GtkWidget *accent_group; /* weak: the panel's stock Accent Color group */
};

G_DEFINE_FINAL_TYPE (CcTurtleAppearance, cc_turtle_appearance, G_TYPE_OBJECT)

static guint
find_choice_index (const char *const *choices, gsize n_choices, const char *value)
{
    for (gsize i = 0; i < n_choices; i++) {
        if (g_strcmp0 (choices[i], value) == 0)
            return (guint) i;
    }
    return 0;
}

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

static GtkWidget *
add_settings_switch (GSettings *settings, AdwPreferencesGroup *group,
                     const char *key, const char *title, const char *subtitle)
{
    GtkWidget *row = adw_switch_row_new ();

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    if (subtitle)
        adw_action_row_set_subtitle (ADW_ACTION_ROW (row), subtitle);
    g_settings_bind (settings, key, row, "active", G_SETTINGS_BIND_DEFAULT);
    adw_preferences_group_add (group, row);
    return row;
}

static GtkWidget *
add_settings_scale (GSettings *settings, AdwPreferencesGroup *group,
                    const char *key, const char *title,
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
    gtk_widget_set_size_request (scale, 220, -1);
    gtk_widget_set_valign (scale, GTK_ALIGN_CENTER);
    adw_action_row_add_suffix (ADW_ACTION_ROW (row), scale);

    if (digits == 0) {
        g_settings_bind_with_mapping (settings, key, adjustment, "value",
                                      G_SETTINGS_BIND_DEFAULT,
                                      int_get_mapping, int_set_mapping, NULL, NULL);
    } else {
        g_settings_bind (settings, key, adjustment, "value", G_SETTINGS_BIND_DEFAULT);
    }
    adw_preferences_group_add (group, row);
    return row;
}

static GtkWidget *
add_settings_color (GSettings *settings, AdwPreferencesGroup *group,
                    const char *key, const char *title)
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

    g_settings_bind_with_mapping (settings, key, button, "rgba",
                                  G_SETTINGS_BIND_DEFAULT,
                                  color_get_mapping, color_set_mapping, NULL, NULL);
    adw_preferences_group_add (group, row);
    return row;
}

/* ---- User-facing tinting controls --------------------------------------- */

static void
on_tint_swatch_clicked (GtkButton *button, CcTurtleAppearance *self)
{
    int idx = GPOINTER_TO_INT (g_object_get_data (G_OBJECT (button), "seed-index"));

    if (self->tint_settings != NULL) {
        g_settings_set_string (self->tint_settings, "color-source", "wallpaper");
        g_settings_set_int (self->tint_settings, "seed-index", idx);
    }
}

static void
on_tint_hue_preview_clicked (CcTurtleAppearance *self)
{
    if (self->tint_settings != NULL)
        g_settings_set_string (self->tint_settings, "color-source", "custom");
}

static void
sync_tint_hue (CcTurtleAppearance *self)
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
on_tint_hue_changed (CcTurtleAppearance *self)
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
rebuild_tint_swatches (CcTurtleAppearance *self)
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
sync_tint_intensity (CcTurtleAppearance *self)
{
    g_autofree char *val = g_settings_get_string (self->tint_settings, "intensity");
    guint idx = find_choice_index (TINT_INTENSITIES, G_N_ELEMENTS (TINT_INTENSITIES), val);

    self->updating = TRUE;
    adw_combo_row_set_selected (self->tint_intensity_row, idx);
    self->updating = FALSE;
}

static void
on_tint_intensity_changed (CcTurtleAppearance *self)
{
    guint idx;

    if (self->updating || self->tint_settings == NULL)
        return;

    idx = adw_combo_row_get_selected (self->tint_intensity_row);
    if (idx < G_N_ELEMENTS (TINT_INTENSITIES))
        g_settings_set_string (self->tint_settings, "intensity", TINT_INTENSITIES[idx]);
}

/* ---- Flatpak access to the app colors ------------------------------------ */

static char *
flatpak_global_override_path (void)
{
    const char *user_dir = g_getenv ("FLATPAK_USER_DIR");

    if (user_dir != NULL && *user_dir != '\0')
        return g_build_filename (user_dir, "overrides", "global", NULL);
    return g_build_filename (g_get_user_data_dir (), "flatpak", "overrides", "global", NULL);
}

/* "xdg-config/gtk-4.0", optionally with a ":ro"/":rw"/":create" mode. */
static gboolean
is_gtk4_filesystem (const char *entry)
{
    return g_str_has_prefix (entry, FLATPAK_GTK4_FILESYSTEM) &&
           (entry[strlen (FLATPAK_GTK4_FILESYSTEM)] == '\0' ||
            entry[strlen (FLATPAK_GTK4_FILESYSTEM)] == ':');
}

static gboolean
flatpak_gtk4_access_get (void)
{
    g_autoptr(GKeyFile) keyfile = g_key_file_new ();
    g_autofree char *path = flatpak_global_override_path ();
    g_auto(GStrv) filesystems = NULL;

    if (!g_key_file_load_from_file (keyfile, path, G_KEY_FILE_KEEP_COMMENTS, NULL))
        return FALSE;
    filesystems = g_key_file_get_string_list (keyfile, "Context", "filesystems", NULL, NULL);
    for (guint i = 0; filesystems != NULL && filesystems[i] != NULL; i++) {
        if (is_gtk4_filesystem (filesystems[i]))
            return TRUE;
    }
    return FALSE;
}

/* Same file and format as `flatpak override --user --filesystem=...`. Turning
 * it off removes the entry (and any "!" denial), rather than adding a denial
 * that would also override apps that ask for it themselves. */
static void
flatpak_gtk4_access_set (gboolean allowed)
{
    g_autoptr(GKeyFile) keyfile = g_key_file_new ();
    g_autoptr(GError) error = NULL;
    g_autofree char *path = flatpak_global_override_path ();
    g_autofree char *dir = g_path_get_dirname (path);
    g_auto(GStrv) filesystems = NULL;
    g_autoptr(GPtrArray) kept = g_ptr_array_new ();

    g_key_file_load_from_file (keyfile, path, G_KEY_FILE_KEEP_COMMENTS, NULL);
    filesystems = g_key_file_get_string_list (keyfile, "Context", "filesystems", NULL, NULL);
    for (guint i = 0; filesystems != NULL && filesystems[i] != NULL; i++) {
        const char *entry = filesystems[i];

        if (is_gtk4_filesystem (entry) ||
            (entry[0] == '!' && is_gtk4_filesystem (entry + 1)))
            continue;
        g_ptr_array_add (kept, (gpointer) entry);
    }
    if (allowed)
        g_ptr_array_add (kept, (gpointer) FLATPAK_GTK4_FILESYSTEM_RO);

    if (kept->len > 0)
        g_key_file_set_string_list (keyfile, "Context", "filesystems",
                                    (const char * const *) kept->pdata, kept->len);
    else
        g_key_file_remove_key (keyfile, "Context", "filesystems", NULL);

    if (g_mkdir_with_parents (dir, 0755) != 0 ||
        !g_key_file_save_to_file (keyfile, path, &error))
        g_warning ("Could not update %s: %s", path,
                   error != NULL ? error->message : g_strerror (errno));
}

static void
on_tint_flatpak_toggled (CcTurtleAppearance *self)
{
    gboolean wanted = adw_switch_row_get_active (ADW_SWITCH_ROW (self->tint_flatpak_row));

    if (wanted != flatpak_gtk4_access_get ())
        flatpak_gtk4_access_set (wanted);
}

static void
sync_tint_visibility (CcTurtleAppearance *self)
{
    gboolean on = self->tint_settings != NULL &&
                  g_settings_get_boolean (self->tint_settings, "enabled");
    gboolean apps = on && g_settings_get_boolean (self->tint_settings, "apps");

    if (self->tint_swatch_row != NULL)
        gtk_widget_set_visible (self->tint_swatch_row, on);
    if (self->tint_hue_row != NULL)
        gtk_widget_set_visible (self->tint_hue_row, on);
    if (self->tint_intensity_row != NULL)
        gtk_widget_set_visible (GTK_WIDGET (self->tint_intensity_row), on);
    if (self->tint_apps_row != NULL)
        gtk_widget_set_visible (self->tint_apps_row, on);
    if (self->tint_flatpak_row != NULL)
        gtk_widget_set_visible (self->tint_flatpak_row, apps);
    /* The shell picks the GNOME accent nearest to the tint while it tints
     * apps, so the stock picker would only be overridden. */
    if (self->accent_group != NULL)
        gtk_widget_set_visible (self->accent_group, !apps);
}

static void
on_tint_setting_changed (GSettings *settings, const char *key, CcTurtleAppearance *self)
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
    } else if (g_strcmp0 (key, "enabled") == 0 || g_strcmp0 (key, "apps") == 0) {
        sync_tint_visibility (self);
    }
}

/* ---- Developer Tuning subpage ------------------------------------------- */

static void
on_blur_reset_clicked (CcTurtleAppearance *self)
{
    g_autoptr(GSettingsSchema) schema = NULL;
    g_auto(GStrv) keys = NULL;

    if (self->blur_settings == NULL)
        return;
    g_object_get (self->blur_settings, "settings-schema", &schema, NULL);
    keys = g_settings_schema_list_keys (schema);
    for (guint i = 0; keys[i] != NULL; i++)
        g_settings_reset (self->blur_settings, keys[i]);
}

static void
on_tint_reset_clicked (CcTurtleAppearance *self)
{
    g_autoptr(GSettingsSchema) schema = NULL;
    g_auto(GStrv) keys = NULL;

    if (self->tint_settings == NULL)
        return;
    g_object_get (self->tint_settings, "settings-schema", &schema, NULL);
    keys = g_settings_schema_list_keys (schema);
    for (guint i = 0; keys[i] != NULL; i++) {
        if (g_strcmp0 (keys[i], "extracted-seeds") == 0)
            continue;
        g_settings_reset (self->tint_settings, keys[i]);
    }
}

static void
sync_dev_tuning_visibility (DevTuningWidgets *w)
{
    CcTurtleAppearance *self = w->owner;
    gboolean blur_on = self->blur_settings != NULL &&
                       g_settings_get_boolean (self->blur_settings, "dock-blur");
    gboolean border_on = self->blur_settings != NULL &&
                         g_settings_get_boolean (self->blur_settings, "dock-border");
    gboolean shadow_on = self->blur_settings != NULL &&
                         g_settings_get_boolean (self->blur_settings, "dock-shadow");
    gboolean tint_on = self->tint_settings != NULL &&
                       g_settings_get_boolean (self->tint_settings, "enabled");
    gboolean tint_border = tint_on &&
                           g_settings_get_boolean (self->tint_settings, "tint-border");

    if (w->blur_radius_row != NULL)
        gtk_widget_set_visible (w->blur_radius_row, blur_on);
    if (w->blur_bg_color_row != NULL)
        gtk_widget_set_visible (w->blur_bg_color_row, !tint_on);
    if (w->blur_border_color_row != NULL)
        gtk_widget_set_visible (w->blur_border_color_row, border_on && !tint_border);
    if (w->blur_border_opacity_row != NULL)
        gtk_widget_set_visible (w->blur_border_opacity_row, border_on);
    if (w->blur_border_width_row != NULL)
        gtk_widget_set_visible (w->blur_border_width_row, border_on);
    if (w->blur_shadow_opacity_row != NULL)
        gtk_widget_set_visible (w->blur_shadow_opacity_row, shadow_on);
    if (w->blur_shadow_size_row != NULL)
        gtk_widget_set_visible (w->blur_shadow_size_row, shadow_on);
    if (w->tint_tuning_group != NULL)
        gtk_widget_set_visible (w->tint_tuning_group, tint_on);
    if (w->tint_border_tone_row != NULL)
        gtk_widget_set_visible (w->tint_border_tone_row, tint_border);
}

static void
on_dev_tuning_setting_changed (GSettings *settings, const char *key, gpointer user_data)
{
    DevTuningWidgets *w = g_object_get_data (G_OBJECT (user_data), "dev-tuning-widgets");

    if (w != NULL)
        sync_dev_tuning_visibility (w);
}

static void
on_dev_tuning_activated (CcTurtleAppearance *self)
{
    AdwNavigationPage *nav_page;
    AdwToolbarView *toolbar;
    AdwPreferencesPage *pref_page;
    DevTuningWidgets *w;

    if (self->panel == NULL)
        return;

    toolbar = ADW_TOOLBAR_VIEW (adw_toolbar_view_new ());
    adw_toolbar_view_add_top_bar (toolbar, adw_header_bar_new ());

    pref_page = ADW_PREFERENCES_PAGE (adw_preferences_page_new ());
    adw_preferences_page_set_description (pref_page,
        _("Temporary tuning options for shell blur, borders, shadows, and surface tones."));
    adw_toolbar_view_set_content (toolbar, GTK_WIDGET (pref_page));

    nav_page = adw_navigation_page_new (GTK_WIDGET (toolbar), _("Developer Tuning"));

    w = g_new0 (DevTuningWidgets, 1);
    w->owner = self;
    g_object_set_data_full (G_OBJECT (nav_page), "dev-tuning-widgets", w, g_free);

    if (self->blur_settings != NULL) {
        AdwPreferencesGroup *group = ADW_PREFERENCES_GROUP (adw_preferences_group_new ());
        GtkWidget *reset = gtk_button_new_with_mnemonic (_("_Restore Defaults"));

        adw_preferences_group_set_title (group, _("Surfaces &amp; Blur"));
        gtk_widget_add_css_class (reset, "flat");
        g_signal_connect_object (reset, "clicked", G_CALLBACK (on_blur_reset_clicked),
                                 self, G_CONNECT_SWAPPED);
        adw_preferences_group_set_header_suffix (group, reset);
        adw_preferences_page_add (pref_page, group);

        add_settings_switch (self->blur_settings, group, "dock-blur", _("Blur"), NULL);
        w->blur_radius_row = add_settings_scale (self->blur_settings, group,
                                                 "dock-blur-radius", _("Blur Radius"),
                                                 0, 100, 1, 0);
        w->blur_bg_color_row = add_settings_color (self->blur_settings, group,
                                                   "dock-background-color", _("Background Color"));
        add_settings_scale (self->blur_settings, group,
                            "dock-background-opacity", _("Background Opacity"),
                            0, 1, 0.01, 2);
        add_settings_switch (self->blur_settings, group, "dock-border", _("Border"), NULL);
        w->blur_border_color_row = add_settings_color (self->blur_settings, group,
                                                       "dock-border-color", _("Border Color"));
        w->blur_border_opacity_row = add_settings_scale (self->blur_settings, group,
                                                         "dock-border-opacity", _("Border Opacity"),
                                                         0, 1, 0.01, 2);
        w->blur_border_width_row = add_settings_scale (self->blur_settings, group,
                                                       "dock-border-width", _("Border Width"),
                                                       1, 4, 1, 0);
        add_settings_switch (self->blur_settings, group, "dock-shadow", _("Drop Shadow"), NULL);
        w->blur_shadow_opacity_row = add_settings_scale (self->blur_settings, group,
                                                         "dock-shadow-opacity", _("Shadow Opacity"),
                                                         0, 1, 0.01, 2);
        w->blur_shadow_size_row = add_settings_scale (self->blur_settings, group,
                                                      "dock-shadow-size", _("Shadow Size"),
                                                      0, 64, 1, 0);

        g_signal_connect_object (self->blur_settings, "changed",
                                 G_CALLBACK (on_dev_tuning_setting_changed), nav_page, 0);
    }

    if (self->tint_settings != NULL) {
        AdwPreferencesGroup *group = ADW_PREFERENCES_GROUP (adw_preferences_group_new ());
        GtkWidget *reset = gtk_button_new_with_mnemonic (_("R_estore Defaults"));

        w->tint_tuning_group = GTK_WIDGET (group);
        adw_preferences_group_set_title (group, _("Tinting Tones"));
        gtk_widget_add_css_class (reset, "flat");
        g_signal_connect_object (reset, "clicked", G_CALLBACK (on_tint_reset_clicked),
                                 self, G_CONNECT_SWAPPED);
        adw_preferences_group_set_header_suffix (group, reset);
        adw_preferences_page_add (pref_page, group);

        add_settings_scale (self->tint_settings, group, "dock-tone", _("Dock Tone"), 2, 35, 1, 0);
        add_settings_scale (self->tint_settings, group, "popup-tone", _("Popup Tone"), 2, 35, 1, 0);
        add_settings_scale (self->tint_settings, group, "overview-tone", _("Overview Tone"), 0, 30, 1, 0);
        add_settings_scale (self->tint_settings, group, "overview-opacity", _("Overview Opacity"),
                            0.0, 1.0, 0.01, 2);
        add_settings_switch (self->tint_settings, group, "tint-border", _("Tint Border"),
                             _("Tint dock and popup borders from the active hue"));
        w->tint_border_tone_row = add_settings_scale (self->tint_settings, group,
                                                      "border-tone", _("Border Tone"),
                                                      30, 98, 1, 0);
        add_settings_switch (self->tint_settings, group, "tint-popup-controls",
                             _("Tint Popup Controls"),
                             _("Tint buttons and cards inside blurred popups"));
        {
            g_autoptr(GSettingsSchema) tint_schema = NULL;

            g_object_get (self->tint_settings, "settings-schema", &tint_schema, NULL);
            if (g_settings_schema_has_key (tint_schema, "seam-tint"))
                add_settings_switch (self->tint_settings, group, "seam-tint", _("Tint Seam"),
                                     _("Color the bar between sliding workspaces instead of black"));
        }

        g_signal_connect_object (self->tint_settings, "changed",
                                 G_CALLBACK (on_dev_tuning_setting_changed), nav_page, 0);
    }

    sync_dev_tuning_visibility (w);
    cc_panel_push_subpage (self->panel, nav_page);
}

/* ---- Lifecycle ---------------------------------------------------------- */

static void
cc_turtle_appearance_dispose (GObject *object)
{
    CcTurtleAppearance *self = CC_TURTLE_APPEARANCE (object);

    g_clear_object (&self->turtle_settings);
    g_clear_object (&self->blur_settings);
    g_clear_object (&self->tint_settings);
    self->panel = NULL;

    G_OBJECT_CLASS (cc_turtle_appearance_parent_class)->dispose (object);
}

static void
cc_turtle_appearance_class_init (CcTurtleAppearanceClass *klass)
{
    GObjectClass *object_class = G_OBJECT_CLASS (klass);

    object_class->dispose = cc_turtle_appearance_dispose;
}

static void
cc_turtle_appearance_init (CcTurtleAppearance *self)
{
}

CcTurtleAppearance *
cc_turtle_appearance_attach (CcPanel *panel, AdwPreferencesPage *page,
                             AdwPreferencesGroup *appearance_group)
{
    CcTurtleAppearance *self;
    GSettingsSchemaSource *source = g_settings_schema_source_get_default ();
    g_autoptr(GSettingsSchema) turtle_schema = NULL;
    g_autoptr(GSettingsSchema) blur_schema = NULL;
    g_autoptr(GSettingsSchema) tint_schema = NULL;
    gboolean has_transparent = FALSE;
    AdwPreferencesGroup *group;

    if (source != NULL) {
        turtle_schema = g_settings_schema_source_lookup (source, TURTLE_SCHEMA, TRUE);
        blur_schema = g_settings_schema_source_lookup (source, TURTLE_BLUR_SCHEMA, TRUE);
        tint_schema = g_settings_schema_source_lookup (source, TURTLE_TINT_SCHEMA, TRUE);
    }

    has_transparent = turtle_schema != NULL &&
                      g_settings_schema_has_key (turtle_schema, "transparent-ui");
    if (!has_transparent && blur_schema == NULL && tint_schema == NULL)
        return NULL;

    self = g_object_new (CC_TYPE_TURTLE_APPEARANCE, NULL);
    self->panel = panel;

    if (has_transparent)
        self->turtle_settings = g_settings_new (TURTLE_SCHEMA);
    if (blur_schema != NULL)
        self->blur_settings = g_settings_new (TURTLE_BLUR_SCHEMA);
    if (tint_schema != NULL)
        self->tint_settings = g_settings_new (TURTLE_TINT_SCHEMA);

    /* Shell Appearance group (Transparent UI + Tinting), positioned between
     * Accent Color and Background in cc-background-panel.blp. */
    if (self->turtle_settings != NULL || self->tint_settings != NULL) {
        if (appearance_group != NULL) {
            group = appearance_group;
            gtk_widget_set_visible (GTK_WIDGET (group), TRUE);
        } else {
            group = ADW_PREFERENCES_GROUP (adw_preferences_group_new ());
            adw_preferences_group_set_title (group, _("Shell Appearance"));
            adw_preferences_page_add (page, group);
        }

        if (self->turtle_settings != NULL) {
            add_settings_switch (self->turtle_settings, group, "transparent-ui",
                                 _("Transparent UI"),
                                 _("Blur and translucency for the dock, popups, and overview"));
        }

        if (self->tint_settings != NULL) {
            GtkWidget *hue_box;
            GtkWidget *hue_scale;
            GtkWidget *hue_btn;
            GtkStringList *model;

            ensure_hue_scale_css ();

            add_settings_switch (self->tint_settings, group, "enabled",
                                 _("Tint Surfaces"),
                                 _("Match shell surfaces to your wallpaper or a custom hue"));

            self->tint_swatch_row = adw_action_row_new ();
            adw_preferences_row_set_title (ADW_PREFERENCES_ROW (self->tint_swatch_row),
                                           _("Wallpaper Color"));
            self->tint_swatch_box = gtk_box_new (GTK_ORIENTATION_HORIZONTAL, 6);
            gtk_widget_set_valign (self->tint_swatch_box, GTK_ALIGN_CENTER);
            adw_action_row_add_suffix (ADW_ACTION_ROW (self->tint_swatch_row), self->tint_swatch_box);
            adw_preferences_group_add (group, self->tint_swatch_row);

            self->tint_hue_row = adw_action_row_new ();
            adw_preferences_row_set_title (ADW_PREFERENCES_ROW (self->tint_hue_row),
                                           _("Custom Hue"));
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
            adw_preferences_group_add (group, self->tint_hue_row);

            self->tint_intensity_row = ADW_COMBO_ROW (adw_combo_row_new ());
            adw_preferences_row_set_title (ADW_PREFERENCES_ROW (self->tint_intensity_row),
                                           _("Intensity"));
            model = gtk_string_list_new (TINT_INTENSITY_LABELS);
            adw_combo_row_set_model (self->tint_intensity_row, G_LIST_MODEL (model));
            g_object_unref (model);
            g_signal_connect_object (self->tint_intensity_row, "notify::selected",
                                     G_CALLBACK (on_tint_intensity_changed), self,
                                     G_CONNECT_SWAPPED);
            adw_preferences_group_add (group, GTK_WIDGET (self->tint_intensity_row));

            if (g_settings_schema_has_key (tint_schema, "apps")) {
                self->tint_apps_row = add_settings_switch (self->tint_settings, group, "apps",
                                                           _("Tint Apps"),
                                                           _("Accent and window colors in GTK 4 apps. Also sets the accent color"));

                self->tint_flatpak_row = adw_switch_row_new ();
                adw_preferences_row_set_title (ADW_PREFERENCES_ROW (self->tint_flatpak_row),
                                               _("Tint Flatpak Apps"));
                adw_action_row_set_subtitle (ADW_ACTION_ROW (self->tint_flatpak_row),
                                             _("Lets Flatpak apps read GTK 4 settings. Open Flatpak apps need a restart"));
                adw_switch_row_set_active (ADW_SWITCH_ROW (self->tint_flatpak_row),
                                           flatpak_gtk4_access_get ());
                g_signal_connect_object (self->tint_flatpak_row, "notify::active",
                                         G_CALLBACK (on_tint_flatpak_toggled), self,
                                         G_CONNECT_SWAPPED);
                adw_preferences_group_add (group, self->tint_flatpak_row);
            }

            sync_tint_intensity (self);
            sync_tint_hue (self);
            rebuild_tint_swatches (self);
            sync_tint_visibility (self);

            g_signal_connect_object (self->tint_settings, "changed",
                                     G_CALLBACK (on_tint_setting_changed), self, 0);
        }
    }

    /* Single button/row for all temporary/development blur & tone tuning. */
    if (self->blur_settings != NULL || self->tint_settings != NULL) {
        AdwPreferencesGroup *dev_group = ADW_PREFERENCES_GROUP (adw_preferences_group_new ());
        GtkWidget *row = adw_action_row_new ();
        GtkWidget *arrow = gtk_image_new_from_icon_name ("go-next-symbolic");

        adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), _("Developer Tuning"));
        adw_action_row_set_subtitle (ADW_ACTION_ROW (row),
                                     _("Blur, border, shadow, and tone tuning"));
        adw_action_row_set_activatable_widget (ADW_ACTION_ROW (row), NULL);
        gtk_list_box_row_set_activatable (GTK_LIST_BOX_ROW (row), TRUE);
        gtk_widget_add_css_class (arrow, "dim-label");
        adw_action_row_add_suffix (ADW_ACTION_ROW (row), arrow);
        g_signal_connect_object (row, "activated", G_CALLBACK (on_dev_tuning_activated),
                                 self, G_CONNECT_SWAPPED);

        adw_preferences_group_add (dev_group, row);
        adw_preferences_page_add (page, dev_group);
    }

    return self;
}

void
cc_turtle_appearance_set_accent_group (CcTurtleAppearance *self,
                                       GtkWidget          *accent_group)
{
    g_return_if_fail (CC_IS_TURTLE_APPEARANCE (self));

    self->accent_group = accent_group;
    sync_tint_visibility (self);
}
