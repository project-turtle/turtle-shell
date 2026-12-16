/* cc-turtle-appearance.c
 *
 * Turtle Shell's controls on the Appearance panel: the Shell Appearance
 * group (Transparency & Blur, Dynamic Tinting, Advanced) and its Advanced
 * subpage, the hub for shell colors and effects: Surfaces & Effects, Surface
 * Tones, Background Window Dimming and Workspace Seam. Windows and
 * Workspaces link straight to the last two
 * (cc_turtle_appearance_open_advanced()).
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-appearance.h"
#include "panels/common/cc-turtle-rows.h"

#include <errno.h>
#include <math.h>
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
    "neutral",
    "soft",
    "bright",
    "bold",
};

static const char *const TINT_INTENSITY_LABELS[] = {
    N_("Neutral"),
    N_("Soft"),
    N_("Bright"),
    N_("Bold"),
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

/* Background Window Dimming and Workspace Seam styles. */
static const char *const DIM_STYLES[] = { "darken", "tint", NULL };
static const char *const DIM_STYLE_LABELS[] = { N_("Darken"), N_("Wallpaper Tint"), NULL };
static const char *const DIM_STYLE_SUBTITLES[] = {
    N_("Make dimmed windows darker"),
    N_("Tint dimmed windows to your wallpaper color"),
    NULL,
};
static const char *const SEAM_STYLE_LABELS[] = { N_("Black"), N_("Wallpaper Tint"), NULL };
static const char *const SEAM_STYLE_SUBTITLES[] = {
    N_("A black bar"),
    N_("A bar in your wallpaper color"),
    NULL,
};

/* Keys each Restore Defaults button resets. */
static const char *const SURFACE_BLUR_KEYS[] = {
    "dock-blur", "dock-blur-radius", "dock-background-color", "dock-background-opacity",
    "dock-border", "dock-border-color", "dock-border-opacity", "dock-border-width",
    "dock-shadow", "dock-shadow-opacity", "dock-shadow-size", NULL,
};
static const char *const SURFACE_TINT_KEYS[] = { "tint-border", "border-tone", NULL };
static const char *const TONE_KEYS[] = {
    "dock-tone", "popup-tone", "overview-tone", "overview-opacity", "tint-popup-controls", NULL,
};
static const char *const DIM_KEYS[] = {
    "dim-style", "dim-darkness", "dim-tone", "dim-opacity", "dim-blur", NULL,
};
static const char *const SEAM_KEYS[] = { "seam-tint", "seam-tone", NULL };

typedef enum {
    SWATCH_SOLID,
    SWATCH_MONOCHROME,
    SWATCH_CUSTOM,
} SwatchKind;

typedef struct {
    SwatchKind kind;
    GdkRGBA color;
    gboolean selected;
} SwatchData;

/* The Advanced subpage's rows that come and go with other settings. */
typedef struct {
    CcTurtleAppearance *owner;
    GtkWidget *live_blur_row;
    GtkWidget *background_color_row;
    GtkWidget *border_color_row;
    GtkWidget *tint_border_row;
    GtkWidget *border_tone_row;
    GtkWidget *tones_group;
    GtkWidget *dim_darkness_row;
    GtkWidget *dim_tone_row;
    GtkWidget *dim_opacity_row;
    GtkWidget *seam_tone_row;
} AdvancedWidgets;

struct _CcTurtleAppearance {
    GObject parent_instance;

    CcPanel *panel; /* weak */

    GSettings *turtle_settings;
    GSettings *blur_settings;
    GSettings *tint_settings;
    gboolean updating;

    GtkWidget *tint_expander;
    GtkWidget *tint_swatch_row;
    GtkWidget *tint_swatch_box;
    GtkWidget *tint_custom_swatch_area; /* weak: inside tint_swatch_box */
    SwatchData tint_custom_swatch;
    GtkWidget *tint_hue_row;
    GtkAdjustment *tint_hue_adjustment;
    GtkWidget *tint_intensity_row;
    GtkAdjustment *tint_intensity_adjustment;
    GtkWidget *tint_apps_row;
    GtkWidget *tint_flatpak_row;
    GtkWidget *accent_group; /* weak: the panel's stock Accent Color group */
};

G_DEFINE_FINAL_TYPE (CcTurtleAppearance, cc_turtle_appearance, G_TYPE_OBJECT)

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

    cairo_save (cr);
    cairo_arc (cr, cx, cy, radius, 0, 2.0 * G_PI);
    cairo_clip (cr);

    if (data->kind == SWATCH_MONOCHROME) {
        /* Diagonal white / gray split so it reads as monochrome on both light
         * and dark backgrounds. */
        cairo_set_source_rgb (cr, 0.94, 0.94, 0.95);
        cairo_paint (cr);

        cairo_move_to (cr, cx - radius, cy + radius);
        cairo_line_to (cr, cx + radius, cy - radius);
        cairo_line_to (cr, cx + radius, cy + radius);
        cairo_close_path (cr);
        cairo_set_source_rgb (cr, 0.43, 0.43, 0.45);
        cairo_fill (cr);
    } else if (data->kind == SWATCH_CUSTOM && !data->selected) {
        /* Smooth angular color wheel when unselected so the dot reads as
         * "pick a custom color"; selecting it fills with the chosen hue. */
        const int steps = 36;
        const double step_rad = (2.0 * G_PI) / steps;
        const double pad = 0.03;

        for (int i = 0; i < steps; i++) {
            double a0 = -G_PI / 2.0 + i * step_rad;
            double a1 = a0 + step_rad + pad;
            GdkRGBA c = rgba_for_hct_hue ((i * 360) / steps);

            cairo_move_to (cr, cx, cy);
            cairo_arc (cr, cx, cy, radius + 1.0, a0, a1);
            cairo_close_path (cr);
            cairo_set_source_rgb (cr, c.red, c.green, c.blue);
            cairo_fill (cr);
        }
    } else {
        cairo_set_source_rgba (cr, data->color.red, data->color.green, data->color.blue, 1.0);
        cairo_paint (cr);
    }
    cairo_restore (cr);

    if (data->selected) {
        cairo_arc (cr, cx, cy, radius - 2.5, 0, 2.0 * G_PI);
        cairo_set_source_rgba (cr, 0.0, 0.0, 0.0, 0.45);
        cairo_set_line_width (cr, 2.0);
        cairo_stroke (cr);

        cairo_arc (cr, cx, cy, radius - 0.6, 0, 2.0 * G_PI);
        cairo_set_source_rgba (cr, 1.0, 1.0, 1.0, 0.95);
        cairo_set_line_width (cr, 2.2);
        cairo_stroke (cr);

        cairo_arc (cr, cx, cy, radius + 0.5, 0, 2.0 * G_PI);
        cairo_set_source_rgba (cr, 0.0, 0.0, 0.0, 0.28);
        cairo_set_line_width (cr, 0.8);
        cairo_stroke (cr);
    } else {
        cairo_arc (cr, cx, cy, radius - 0.5, 0, 2.0 * G_PI);
        cairo_set_source_rgba (cr, 0.0, 0.0, 0.0, 0.22);
        cairo_set_line_width (cr, 1.0);
        cairo_stroke (cr);
    }
}

static GtkWidget *
color_row_new (GSettings *settings, const char *key, const char *title)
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
    return row;
}

static gboolean
tint_enabled (CcTurtleAppearance *self)
{
    return self->tint_settings != NULL &&
           g_settings_get_boolean (self->tint_settings, "enabled");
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
on_tint_monochrome_clicked (CcTurtleAppearance *self)
{
    if (self->tint_settings != NULL)
        g_settings_set_string (self->tint_settings, "color-source", "monochrome");
}

static void
on_tint_custom_clicked (CcTurtleAppearance *self)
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

    self->tint_custom_swatch.kind = SWATCH_CUSTOM;
    self->tint_custom_swatch.color = rgba_for_hct_hue (hue);
    self->tint_custom_swatch.selected = (g_strcmp0 (source, "custom") == 0);
    if (self->tint_custom_swatch_area != NULL)
        gtk_widget_queue_draw (self->tint_custom_swatch_area);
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

    self->tint_custom_swatch.kind = SWATCH_CUSTOM;
    self->tint_custom_swatch.color = rgba_for_hct_hue (hue);
    self->tint_custom_swatch.selected = TRUE;
    if (self->tint_custom_swatch_area != NULL)
        gtk_widget_queue_draw (self->tint_custom_swatch_area);
}

static GtkWidget *
make_swatch_button (SwatchData     *data,
                    GDestroyNotify  destroy,
                    const char     *tooltip,
                    GtkWidget     **area_out)
{
    GtkWidget *btn = gtk_button_new ();
    GtkWidget *area = gtk_drawing_area_new ();

    gtk_drawing_area_set_content_width (GTK_DRAWING_AREA (area), 30);
    gtk_drawing_area_set_content_height (GTK_DRAWING_AREA (area), 30);
    gtk_drawing_area_set_draw_func (GTK_DRAWING_AREA (area), draw_swatch, data, destroy);

    gtk_button_set_child (GTK_BUTTON (btn), area);
    gtk_widget_add_css_class (btn, "flat");
    gtk_widget_add_css_class (btn, "circular");
    if (tooltip != NULL) {
        gtk_widget_set_tooltip_text (btn, tooltip);
        gtk_accessible_update_property (GTK_ACCESSIBLE (btn),
                                        GTK_ACCESSIBLE_PROPERTY_LABEL, tooltip, -1);
    }
    if (area_out != NULL)
        *area_out = area;
    return btn;
}

static void
rebuild_tint_swatches (CcTurtleAppearance *self)
{
    g_auto(GStrv) seeds = NULL;
    g_autofree char *source = NULL;
    gboolean is_wallpaper;
    gboolean is_monochrome;
    gboolean is_custom;
    GtkWidget *child;
    GtkWidget *sep;
    GtkWidget *mono_btn;
    GtkWidget *custom_btn;
    SwatchData *mono_data;
    int selected;
    int hue;
    guint count;

    if (self->tint_swatch_box == NULL || self->tint_settings == NULL)
        return;

    self->tint_custom_swatch_area = NULL;
    while ((child = gtk_widget_get_first_child (self->tint_swatch_box)) != NULL)
        gtk_box_remove (GTK_BOX (self->tint_swatch_box), child);

    seeds = g_settings_get_strv (self->tint_settings, "extracted-seeds");
    source = g_settings_get_string (self->tint_settings, "color-source");
    is_wallpaper = (g_strcmp0 (source, "wallpaper") == 0);
    is_monochrome = (g_strcmp0 (source, "monochrome") == 0);
    is_custom = (g_strcmp0 (source, "custom") == 0);
    count = g_strv_length (seeds);
    selected = g_settings_get_int (self->tint_settings, "seed-index");
    hue = g_settings_get_int (self->tint_settings, "custom-hue");

    /* 1. Wallpaper swatches (or a placeholder until extraction finishes). */
    if (count == 0) {
        GtkWidget *label = gtk_label_new (_("Waiting for wallpaper…"));
        gtk_widget_add_css_class (label, "dim-label");
        gtk_box_append (GTK_BOX (self->tint_swatch_box), label);
    } else {
        if (selected < 0 || (guint) selected >= count)
            selected = 0;

        for (guint i = 0; i < count; i++) {
            SwatchData *data = g_new0 (SwatchData, 1);
            GtkWidget *btn;

            data->kind = SWATCH_SOLID;
            if (!gdk_rgba_parse (&data->color, seeds[i]))
                data->color = (GdkRGBA) { 0.26, 0.52, 0.96, 1.0 };
            data->selected = is_wallpaper && ((int) i == selected);

            btn = make_swatch_button (data, g_free, seeds[i], NULL);
            g_object_set_data (G_OBJECT (btn), "seed-index", GINT_TO_POINTER ((int) i));
            g_signal_connect (btn, "clicked", G_CALLBACK (on_tint_swatch_clicked), self);
            gtk_box_append (GTK_BOX (self->tint_swatch_box), btn);
        }
    }

    /* 2. Divider separating wallpaper colors from Monochrome & Custom. */
    sep = gtk_separator_new (GTK_ORIENTATION_VERTICAL);
    gtk_widget_set_valign (sep, GTK_ALIGN_CENTER);
    gtk_widget_set_size_request (sep, -1, 20);
    gtk_widget_set_margin_start (sep, 2);
    gtk_widget_set_margin_end (sep, 2);
    gtk_box_append (GTK_BOX (self->tint_swatch_box), sep);

    /* 3. Monochrome (white/gray) swatch. */
    mono_data = g_new0 (SwatchData, 1);
    mono_data->kind = SWATCH_MONOCHROME;
    mono_data->selected = is_monochrome;
    mono_btn = make_swatch_button (mono_data, g_free, _("Monochrome"), NULL);
    g_signal_connect_object (mono_btn, "clicked",
                             G_CALLBACK (on_tint_monochrome_clicked), self,
                             G_CONNECT_SWAPPED);
    gtk_box_append (GTK_BOX (self->tint_swatch_box), mono_btn);

    /* 4. Custom color swatch (selecting it reveals the hue slider below). */
    self->tint_custom_swatch.kind = SWATCH_CUSTOM;
    self->tint_custom_swatch.color = rgba_for_hct_hue (hue);
    self->tint_custom_swatch.selected = is_custom;
    custom_btn = make_swatch_button (&self->tint_custom_swatch, NULL, _("Custom Color"),
                                     &self->tint_custom_swatch_area);
    g_signal_connect_object (custom_btn, "clicked",
                             G_CALLBACK (on_tint_custom_clicked), self,
                             G_CONNECT_SWAPPED);
    gtk_box_append (GTK_BOX (self->tint_swatch_box), custom_btn);
}

static void
sync_tint_intensity (CcTurtleAppearance *self)
{
    g_autofree char *val = NULL;
    guint idx;

    if (self->tint_settings == NULL || self->tint_intensity_adjustment == NULL)
        return;

    val = g_settings_get_string (self->tint_settings, "intensity");
    idx = find_choice_index (TINT_INTENSITIES, G_N_ELEMENTS (TINT_INTENSITIES), val, 1);

    self->updating = TRUE;
    gtk_adjustment_set_value (self->tint_intensity_adjustment, (double) idx);
    self->updating = FALSE;
}

static void
on_tint_intensity_changed (CcTurtleAppearance *self)
{
    int idx;

    if (self->updating || self->tint_settings == NULL || self->tint_intensity_adjustment == NULL)
        return;

    idx = CLAMP ((int) (gtk_adjustment_get_value (self->tint_intensity_adjustment) + 0.5),
                 0, (int) G_N_ELEMENTS (TINT_INTENSITIES) - 1);
    g_autofree char *current = g_settings_get_string (self->tint_settings, "intensity");
    if (g_strcmp0 (current, TINT_INTENSITIES[idx]) != 0)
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

/* The Dynamic Tinting expander itself hides its rows while off. */
static void
sync_tint_visibility (CcTurtleAppearance *self)
{
    g_autofree char *source = self->tint_settings != NULL
        ? g_settings_get_string (self->tint_settings, "color-source") : NULL;
    gboolean is_custom = g_strcmp0 (source, "custom") == 0;
    gboolean is_monochrome = g_strcmp0 (source, "monochrome") == 0;
    gboolean apps = tint_enabled (self) &&
                    cc_turtle_settings_has_key (self->tint_settings, "apps") &&
                    g_settings_get_boolean (self->tint_settings, "apps");

    if (self->tint_hue_row != NULL)
        gtk_widget_set_visible (self->tint_hue_row, is_custom);
    if (self->tint_intensity_row != NULL)
        gtk_widget_set_visible (self->tint_intensity_row, !is_monochrome);
    if (self->tint_flatpak_row != NULL)
        gtk_widget_set_visible (self->tint_flatpak_row,
                                g_settings_get_boolean (self->tint_settings, "apps"));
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
        sync_tint_visibility (self);
    } else if (g_strcmp0 (key, "custom-hue") == 0) {
        sync_tint_hue (self);
    } else if (g_strcmp0 (key, "intensity") == 0) {
        sync_tint_intensity (self);
    } else if (g_strcmp0 (key, "enabled") == 0 || g_strcmp0 (key, "apps") == 0) {
        sync_tint_visibility (self);
    }
}

/* ---- Shell Appearance → Advanced --------------------------------------- */

static void
sync_advanced_visibility (AdvancedWidgets *w)
{
    CcTurtleAppearance *self = w->owner;
    gboolean transparent = self->turtle_settings == NULL ||
                           !cc_turtle_settings_has_key (self->turtle_settings, "transparent-ui") ||
                           g_settings_get_boolean (self->turtle_settings, "transparent-ui");
    gboolean tinted = tint_enabled (self);
    gboolean tint_border = tinted && g_settings_get_boolean (self->tint_settings, "tint-border");

    if (w->live_blur_row != NULL)
        gtk_widget_set_visible (w->live_blur_row, transparent);
    if (w->background_color_row != NULL)
        gtk_widget_set_visible (w->background_color_row, !tinted);
    if (w->border_color_row != NULL)
        gtk_widget_set_visible (w->border_color_row, !tint_border);
    if (w->tint_border_row != NULL)
        gtk_widget_set_visible (w->tint_border_row, tinted);
    if (w->border_tone_row != NULL)
        gtk_widget_set_visible (w->border_tone_row, tint_border);
    if (w->tones_group != NULL)
        gtk_widget_set_visible (w->tones_group, tinted);

    if (w->dim_darkness_row != NULL) {
        g_autofree char *style = g_settings_get_string (self->turtle_settings, "dim-style");
        gboolean tint = g_strcmp0 (style, "tint") == 0;

        gtk_widget_set_visible (w->dim_darkness_row, !tint);
        gtk_widget_set_visible (w->dim_tone_row, tint);
        gtk_widget_set_visible (w->dim_opacity_row, tint);
    }
    if (w->seam_tone_row != NULL)
        gtk_widget_set_visible (w->seam_tone_row, g_settings_get_boolean (self->tint_settings, "seam-tint"));
}

static void
on_advanced_setting_changed (GSettings *settings, const char *key, gpointer user_data)
{
    AdvancedWidgets *w = g_object_get_data (G_OBJECT (user_data), "turtle-advanced-widgets");

    if (w != NULL)
        sync_advanced_visibility (w);
}

static const char *const *
translated (const char *const *strings, GPtrArray **out)
{
    *out = g_ptr_array_new ();
    for (guint i = 0; strings[i] != NULL; i++)
        g_ptr_array_add (*out, (gpointer) _(strings[i]));
    g_ptr_array_add (*out, NULL);
    return (const char *const *) (*out)->pdata;
}

/* Surfaces & Effects: the blur, border and shadow of the dock and popups. */
static void
add_surfaces_group (CcTurtleAppearance *self, AdwPreferencesPage *page, AdvancedWidgets *w)
{
    AdwPreferencesGroup *group = cc_turtle_group_new (page, _("Surfaces &amp; Effects"), NULL);
    GSettings *blur = self->blur_settings;
    GtkWidget *expander;

    cc_turtle_group_add_restore_defaults (group, blur, SURFACE_BLUR_KEYS);
    if (self->tint_settings != NULL)
        cc_turtle_group_add_restore_defaults (group, self->tint_settings, SURFACE_TINT_KEYS);

    expander = cc_turtle_expander_row_new (blur, "dock-blur", _("_Live Blur"),
                                           _("Blur what is behind the dock and popups"));
    w->live_blur_row = expander;
    adw_expander_row_add_row (ADW_EXPANDER_ROW (expander),
                              cc_turtle_scale_row_new (blur, "dock-blur-radius", _("Blur Radius"), NULL,
                                                       0, 100, 1, CC_TURTLE_UNIT_PX));
    adw_expander_row_add_row (ADW_EXPANDER_ROW (expander),
                              cc_turtle_scale_row_new (blur, "dock-background-opacity",
                                                       _("Background Opacity"), NULL,
                                                       0, 1, 0.01, CC_TURTLE_UNIT_PERCENT));
    w->background_color_row = color_row_new (blur, "dock-background-color", _("Background Color"));
    adw_expander_row_add_row (ADW_EXPANDER_ROW (expander), w->background_color_row);
    adw_preferences_group_add (group, expander);

    expander = cc_turtle_expander_row_new (blur, "dock-border", _("_Border"),
                                           _("A thin outline around the dock and popups"));
    w->border_color_row = color_row_new (blur, "dock-border-color", _("Border Color"));
    adw_expander_row_add_row (ADW_EXPANDER_ROW (expander), w->border_color_row);
    adw_expander_row_add_row (ADW_EXPANDER_ROW (expander),
                              cc_turtle_scale_row_new (blur, "dock-border-opacity", _("Border Opacity"), NULL,
                                                       0, 1, 0.01, CC_TURTLE_UNIT_PERCENT));
    adw_expander_row_add_row (ADW_EXPANDER_ROW (expander),
                              cc_turtle_scale_row_new (blur, "dock-border-width", _("Border Width"), NULL,
                                                       1, 4, 1, CC_TURTLE_UNIT_PX));
    if (self->tint_settings != NULL) {
        w->tint_border_row = cc_turtle_switch_row_new (self->tint_settings, "tint-border", _("Tint Border"),
                                                       _("Color the border to match tinted surfaces"));
        adw_expander_row_add_row (ADW_EXPANDER_ROW (expander), w->tint_border_row);
        w->border_tone_row = cc_turtle_scale_row_new (self->tint_settings, "border-tone", _("Border Tone"),
                                                      _("Lower is darker"), 30, 98, 1, CC_TURTLE_UNIT_NONE);
        adw_expander_row_add_row (ADW_EXPANDER_ROW (expander), w->border_tone_row);
    }
    adw_preferences_group_add (group, expander);

    expander = cc_turtle_expander_row_new (blur, "dock-shadow", _("_Drop Shadow"),
                                           _("A soft shadow under the dock and popups"));
    adw_expander_row_add_row (ADW_EXPANDER_ROW (expander),
                              cc_turtle_scale_row_new (blur, "dock-shadow-opacity", _("Shadow Opacity"), NULL,
                                                       0, 1, 0.01, CC_TURTLE_UNIT_PERCENT));
    adw_expander_row_add_row (ADW_EXPANDER_ROW (expander),
                              cc_turtle_scale_row_new (blur, "dock-shadow-size", _("Shadow Size"), NULL,
                                                       0, 64, 1, CC_TURTLE_UNIT_PX));
    adw_preferences_group_add (group, expander);
}

/* Surface Tones: how light each tinted surface is. */
static void
add_tones_group (CcTurtleAppearance *self, AdwPreferencesPage *page, AdvancedWidgets *w)
{
    GSettings *tint = self->tint_settings;
    AdwPreferencesGroup *group = cc_turtle_group_new (page, _("Surface Tones"),
                                                      _("Lightness of tinted surfaces (lower is darker)"));

    w->tones_group = GTK_WIDGET (group);
    cc_turtle_group_add_restore_defaults (group, tint, TONE_KEYS);
    adw_preferences_group_add (group, cc_turtle_scale_row_new (tint, "dock-tone", _("Dock Tone"), NULL,
                                                               2, 35, 1, CC_TURTLE_UNIT_NONE));
    adw_preferences_group_add (group, cc_turtle_scale_row_new (tint, "popup-tone", _("Popup Tone"), NULL,
                                                               2, 35, 1, CC_TURTLE_UNIT_NONE));
    adw_preferences_group_add (group, cc_turtle_scale_row_new (tint, "overview-tone", _("Overview Tone"), NULL,
                                                               0, 30, 1, CC_TURTLE_UNIT_NONE));
    adw_preferences_group_add (group, cc_turtle_scale_row_new (tint, "overview-opacity", _("Overview Opacity"),
                                                               NULL, 0, 1, 0.01, CC_TURTLE_UNIT_PERCENT));
    adw_preferences_group_add (group, cc_turtle_switch_row_new (tint, "tint-popup-controls",
                                                                _("Tint Popup Controls"),
                                                                _("Tint buttons and cards inside blurred popups")));
}

/* Background Window Dimming: how windows waiting for a click look. */
static AdwPreferencesGroup *
add_dimming_group (CcTurtleAppearance *self, AdwPreferencesPage *page, AdvancedWidgets *w)
{
    GSettings *settings = self->turtle_settings;
    AdwPreferencesGroup *group = cc_turtle_group_new (page, _("Background Window Dimming"),
                                                      _("Color and look of dimmed windows"));
    g_autoptr(GPtrArray) labels = NULL;
    g_autoptr(GPtrArray) subtitles = NULL;

    cc_turtle_group_add_restore_defaults (group, settings, DIM_KEYS);
    adw_preferences_group_add (group,
                               cc_turtle_toggle_row_new (settings, "dim-style", _("Style"), DIM_STYLES,
                                                         translated (DIM_STYLE_LABELS, &labels),
                                                         translated (DIM_STYLE_SUBTITLES, &subtitles)));
    w->dim_darkness_row = cc_turtle_scale_row_new (settings, "dim-darkness", _("Darkness"), NULL,
                                                   0, 0.8, 0.01, CC_TURTLE_UNIT_PERCENT);
    adw_preferences_group_add (group, w->dim_darkness_row);
    w->dim_tone_row = cc_turtle_scale_row_new (settings, "dim-tone", _("Tone"), _("Lower is darker"),
                                               0, 30, 1, CC_TURTLE_UNIT_NONE);
    adw_preferences_group_add (group, w->dim_tone_row);
    w->dim_opacity_row = cc_turtle_scale_row_new (settings, "dim-opacity", _("Opacity"), NULL,
                                                  0, 1, 0.01, CC_TURTLE_UNIT_PERCENT);
    adw_preferences_group_add (group, w->dim_opacity_row);
    adw_preferences_group_add (group, cc_turtle_switch_row_new (settings, "dim-blur", _("Blur Dimmed Windows"),
                                                                _("Add a subtle blur to inactive windows")));
    return group;
}

/* Workspace Seam: the color of the bar between sliding workspaces (its
 * width is on the Workspaces page). */
static AdwPreferencesGroup *
add_seam_group (CcTurtleAppearance *self, AdwPreferencesPage *page, AdvancedWidgets *w)
{
    GSettings *tint = self->tint_settings;
    AdwPreferencesGroup *group = cc_turtle_group_new (page, _("Workspace Seam"),
                                                      _("Color of the dividing bar between workspaces"));
    g_autoptr(GPtrArray) labels = NULL;
    g_autoptr(GPtrArray) subtitles = NULL;

    cc_turtle_group_add_restore_defaults (group, tint, SEAM_KEYS);
    adw_preferences_group_add (group,
                               cc_turtle_toggle_row_new (tint, "seam-tint", _("Style"), NULL,
                                                         translated (SEAM_STYLE_LABELS, &labels),
                                                         translated (SEAM_STYLE_SUBTITLES, &subtitles)));
    w->seam_tone_row = cc_turtle_scale_row_new (tint, "seam-tone", _("Tone"), _("Lower is darker"),
                                                0, 30, 1, CC_TURTLE_UNIT_NONE);
    adw_preferences_group_add (group, w->seam_tone_row);
    return group;
}

void
cc_turtle_appearance_open_advanced (CcTurtleAppearance *self, const char *focus)
{
    AdwNavigationPage *nav_page;
    AdwPreferencesPage *page;
    AdwPreferencesGroup *dim_group = NULL;
    AdwPreferencesGroup *seam_group = NULL;
    AdvancedWidgets *w;

    g_return_if_fail (CC_IS_TURTLE_APPEARANCE (self));
    if (self->panel == NULL)
        return;

    nav_page = cc_turtle_subpage_new (_("Advanced"), &page);
    w = g_new0 (AdvancedWidgets, 1);
    w->owner = self;
    g_object_set_data_full (G_OBJECT (nav_page), "turtle-advanced-widgets", w, g_free);

    if (self->blur_settings != NULL) {
        add_surfaces_group (self, page, w);
        g_signal_connect_object (self->blur_settings, "changed",
                                 G_CALLBACK (on_advanced_setting_changed), nav_page, 0);
    }
    if (self->tint_settings != NULL)
        add_tones_group (self, page, w);
    if (cc_turtle_settings_has_key (self->turtle_settings, "dim-style"))
        dim_group = add_dimming_group (self, page, w);
    if (cc_turtle_settings_has_key (self->tint_settings, "seam-tone"))
        seam_group = add_seam_group (self, page, w);

    if (self->tint_settings != NULL)
        g_signal_connect_object (self->tint_settings, "changed",
                                 G_CALLBACK (on_advanced_setting_changed), nav_page, 0);
    if (self->turtle_settings != NULL)
        g_signal_connect_object (self->turtle_settings, "changed",
                                 G_CALLBACK (on_advanced_setting_changed), nav_page, 0);
    sync_advanced_visibility (w);

    if (g_strcmp0 (focus, "dimming") == 0 && dim_group != NULL)
        cc_turtle_focus_group_when_shown (nav_page, dim_group);
    else if (g_strcmp0 (focus, "seam") == 0 && seam_group != NULL)
        cc_turtle_focus_group_when_shown (nav_page, seam_group);

    cc_panel_push_subpage (self->panel, nav_page);
}

static void
on_advanced_activated (CcTurtleAppearance *self)
{
    cc_turtle_appearance_open_advanced (self, NULL);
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
    AdwPreferencesGroup *group;
    GtkWidget *row;

    self = g_object_new (CC_TYPE_TURTLE_APPEARANCE, NULL);
    self->panel = panel;
    self->turtle_settings = cc_turtle_settings_new_if_installed (TURTLE_SCHEMA);
    self->blur_settings = cc_turtle_settings_new_if_installed (TURTLE_BLUR_SCHEMA);
    self->tint_settings = cc_turtle_settings_new_if_installed (TURTLE_TINT_SCHEMA);

    if (!cc_turtle_settings_has_key (self->turtle_settings, "transparent-ui") &&
        self->blur_settings == NULL && self->tint_settings == NULL) {
        g_object_unref (self);
        return NULL;
    }

    /* Shell Appearance, between Accent Color and Background in
     * cc-background-panel.blp. */
    if (appearance_group != NULL) {
        group = appearance_group;
        gtk_widget_set_visible (GTK_WIDGET (group), TRUE);
    } else {
        group = cc_turtle_group_new (page, _("Shell Appearance"), NULL);
    }

    if (cc_turtle_settings_has_key (self->turtle_settings, "transparent-ui"))
        adw_preferences_group_add (group,
                                   cc_turtle_switch_row_new (self->turtle_settings, "transparent-ui",
                                                             _("_Transparency &amp; Blur"),
                                                             _("Blur behind the dock, popups, and overview")));

    if (self->tint_settings != NULL) {
        AdwExpanderRow *expander;
        GtkWidget *hue_scale;
        GtkWidget *intensity_scale;

        ensure_hue_scale_css ();

        self->tint_expander = cc_turtle_expander_row_new (self->tint_settings, "enabled",
                                                          _("D_ynamic Tinting"),
                                                          _("Match shell colors to your wallpaper or a custom color"));
        expander = ADW_EXPANDER_ROW (self->tint_expander);

        self->tint_swatch_row = adw_action_row_new ();
        adw_preferences_row_set_title (ADW_PREFERENCES_ROW (self->tint_swatch_row), _("Color"));
        self->tint_swatch_box = gtk_box_new (GTK_ORIENTATION_HORIZONTAL, 6);
        gtk_widget_set_valign (self->tint_swatch_box, GTK_ALIGN_CENTER);
        adw_action_row_add_suffix (ADW_ACTION_ROW (self->tint_swatch_row), self->tint_swatch_box);
        adw_expander_row_add_row (expander, self->tint_swatch_row);

        self->tint_hue_row = adw_action_row_new ();
        adw_preferences_row_set_title (ADW_PREFERENCES_ROW (self->tint_hue_row), _("Custom Hue"));
        self->tint_hue_adjustment = gtk_adjustment_new (260, 0, 360, 1, 15, 0);
        hue_scale = gtk_scale_new (GTK_ORIENTATION_HORIZONTAL, self->tint_hue_adjustment);
        gtk_scale_set_draw_value (GTK_SCALE (hue_scale), FALSE);
        gtk_range_set_round_digits (GTK_RANGE (hue_scale), 0);
        gtk_widget_set_size_request (hue_scale, 240, -1);
        gtk_widget_set_valign (hue_scale, GTK_ALIGN_CENTER);
        gtk_widget_add_css_class (hue_scale, "turtle-hue-scale");
        gtk_accessible_update_property (GTK_ACCESSIBLE (hue_scale), GTK_ACCESSIBLE_PROPERTY_LABEL,
                                        _("Custom Hue"), -1);
        g_signal_connect_object (self->tint_hue_adjustment, "value-changed",
                                 G_CALLBACK (on_tint_hue_changed), self, G_CONNECT_SWAPPED);
        adw_action_row_add_suffix (ADW_ACTION_ROW (self->tint_hue_row), hue_scale);
        adw_action_row_set_activatable_widget (ADW_ACTION_ROW (self->tint_hue_row), hue_scale);
        adw_expander_row_add_row (expander, self->tint_hue_row);

        self->tint_intensity_row = adw_action_row_new ();
        adw_preferences_row_set_title (ADW_PREFERENCES_ROW (self->tint_intensity_row), _("Intensity"));
        self->tint_intensity_adjustment = gtk_adjustment_new (1, 0, G_N_ELEMENTS (TINT_INTENSITIES) - 1, 1, 1, 0);
        intensity_scale = gtk_scale_new (GTK_ORIENTATION_HORIZONTAL, self->tint_intensity_adjustment);
        gtk_scale_set_draw_value (GTK_SCALE (intensity_scale), FALSE);
        gtk_scale_set_has_origin (GTK_SCALE (intensity_scale), TRUE);
        gtk_scale_set_digits (GTK_SCALE (intensity_scale), 0);
        gtk_range_set_round_digits (GTK_RANGE (intensity_scale), 0);
        gtk_widget_set_size_request (intensity_scale, 240, -1);
        gtk_widget_set_valign (intensity_scale, GTK_ALIGN_CENTER);
        for (guint i = 0; i < G_N_ELEMENTS (TINT_INTENSITY_LABELS); i++)
            gtk_scale_add_mark (GTK_SCALE (intensity_scale), (double) i, GTK_POS_BOTTOM,
                                _(TINT_INTENSITY_LABELS[i]));
        gtk_accessible_update_property (GTK_ACCESSIBLE (intensity_scale), GTK_ACCESSIBLE_PROPERTY_LABEL,
                                        _("Intensity"), -1);
        g_signal_connect_object (self->tint_intensity_adjustment, "value-changed",
                                 G_CALLBACK (on_tint_intensity_changed), self, G_CONNECT_SWAPPED);
        adw_action_row_add_suffix (ADW_ACTION_ROW (self->tint_intensity_row), intensity_scale);
        adw_action_row_set_activatable_widget (ADW_ACTION_ROW (self->tint_intensity_row), intensity_scale);
        adw_expander_row_add_row (expander, self->tint_intensity_row);

        if (cc_turtle_settings_has_key (self->tint_settings, "apps")) {
            self->tint_apps_row = cc_turtle_switch_row_new (self->tint_settings, "apps", _("Tint Apps"),
                                                            _("Apply the same color palette to supported apps"));
            adw_expander_row_add_row (expander, self->tint_apps_row);

            self->tint_flatpak_row = adw_switch_row_new ();
            adw_preferences_row_set_title (ADW_PREFERENCES_ROW (self->tint_flatpak_row),
                                           _("Include Flatpak Apps"));
            adw_action_row_set_subtitle (ADW_ACTION_ROW (self->tint_flatpak_row),
                                         _("Allow Flatpak apps to use tinted colors (restart open apps)"));
            adw_switch_row_set_active (ADW_SWITCH_ROW (self->tint_flatpak_row),
                                       flatpak_gtk4_access_get ());
            g_signal_connect_object (self->tint_flatpak_row, "notify::active",
                                     G_CALLBACK (on_tint_flatpak_toggled), self,
                                     G_CONNECT_SWAPPED);
            adw_expander_row_add_row (expander, self->tint_flatpak_row);
        }
        adw_preferences_group_add (group, self->tint_expander);

        sync_tint_intensity (self);
        sync_tint_hue (self);
        rebuild_tint_swatches (self);
        sync_tint_visibility (self);

        g_signal_connect_object (self->tint_settings, "changed",
                                 G_CALLBACK (on_tint_setting_changed), self, 0);
    }

    /* Advanced: the end of Shell Appearance. */
    row = cc_turtle_nav_row_new (_("_Advanced"),
                                 _("Blur, borders, shadows, surface tones, dimming, and seam color"),
                                 NULL);
    g_signal_connect_object (row, "activated", G_CALLBACK (on_advanced_activated),
                             self, G_CONNECT_SWAPPED);
    adw_preferences_group_add (group, row);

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
