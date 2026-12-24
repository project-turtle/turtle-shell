/* cc-turtle-appearance.c
 *
 * Turtle Shell's controls on the Appearance panel:
 *  - Color: unified single-row swatch picker (Wallpaper | GNOME presets |
 *    Custom hue), conditional Custom Hue slider, 3-step illustrated color
 *    mode (Accent Only | Shell | Shell & Apps), conditional Intensity slider,
 *    and conditional Flatpak Apps prompt (with restart notice dialog).
 *  - Shell Appearance: Transparency & Blur, Animations and Advanced.
 *  - Advanced subpage: Surfaces & Effects, Surface Tones, App Styling
 *    Compatibility (GTK 4 stylesheet override & Flatpak access), Background
 *    Window Dimming, and Workspace Seam. Windows and Workspaces link straight
 *    to the last two (cc_turtle_appearance_open_advanced()).
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-appearance.h"
#include "panels/common/cc-content-row.h"
#include "panels/common/cc-list-row.h"
#include "panels/common/cc-turtle-rows.h"

#include <errno.h>
#include <math.h>
#include <string.h>
#include <glib/gi18n.h>

#define INTERFACE_SCHEMA "org.gnome.desktop.interface"
#define TURTLE_SCHEMA "org.gnome.shell.turtle"
#define TURTLE_BLUR_SCHEMA "org.gnome.shell.turtle.blur"
#define TURTLE_TINT_SCHEMA "org.gnome.shell.turtle.tint"

/* Flatpak apps read GTK 4 user CSS from their own config folder; this
 * override makes Flatpak bind-mount ~/.config/gtk-4.0 there (read-only), so
 * they get Turtle's app colors (js/ui/turtle/appTint.js). */
#define FLATPAK_GTK4_FILESYSTEM "xdg-config/gtk-4.0"
#define FLATPAK_GTK4_FILESYSTEM_RO FLATPAK_GTK4_FILESYSTEM ":ro"

typedef struct {
    const char *id;
    const char *label;
    const char *hex;
} GnomeAccent;

/* Stock GNOME / libadwaita accent presets, in GNOME Settings order. */
static const GnomeAccent GNOME_ACCENTS[] = {
    { "blue",   N_("Blue"),   "#3584e4" },
    { "teal",   N_("Teal"),   "#2190a4" },
    { "green",  N_("Green"),  "#3a944a" },
    { "yellow", N_("Yellow"), "#c88800" },
    { "orange", N_("Orange"), "#ed5b00" },
    { "red",    N_("Red"),    "#e62d42" },
    { "pink",   N_("Pink"),   "#d56199" },
    { "purple", N_("Purple"), "#9141ac" },
    { "slate",  N_("Slate"),  "#6f8396" },
};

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

typedef enum {
    COLOR_MODE_ACCENT = 0,
    COLOR_MODE_SHELL = 1,
    COLOR_MODE_SHELL_AND_APPS = 2,
    N_COLOR_MODES = 3,
} ColorMode;

static const char *const COLOR_MODE_LABELS[N_COLOR_MODES] = {
    N_("Accent _Only"),
    N_("_Shell"),
    N_("Shell & A_pps"),
};

static const char *const COLOR_MODE_A11Y_LABELS[N_COLOR_MODES] = {
    N_("Accent Only"),
    N_("Shell"),
    N_("Shell & Apps"),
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
    GtkWidget *background_opacity_row;
    GtkWidget *background_color_row;
    GtkWidget *border_color_row;
    GtkWidget *tint_border_row;
    GtkWidget *border_tone_row;
    GtkWidget *tones_group;
    GtkWidget *flatpak_switch_row;
    GtkWidget *dim_darkness_row;
    GtkWidget *dim_tone_row;
    GtkWidget *dim_opacity_row;
    GtkWidget *seam_tone_row;
} AdvancedWidgets;

struct _CcTurtleAppearance {
    GObject parent_instance;

    CcPanel *panel; /* weak */

    GSettings *interface_settings;
    GSettings *turtle_settings;
    GSettings *blur_settings;
    GSettings *tint_settings;
    gboolean updating;

    GtkWidget *swatch_wrap;
    GtkWidget *custom_swatch_area; /* weak: inside swatch_wrap */
    SwatchData custom_swatch;
    GtkWidget *hue_row;
    GtkAdjustment *hue_adjustment;

    GtkWidget *mode_row;
    GtkWidget *mode_buttons[N_COLOR_MODES];
    GtkWidget *mode_areas[N_COLOR_MODES];

    GtkWidget *tint_intensity_row;
    GtkAdjustment *tint_intensity_adjustment;
    GtkWidget *tint_flatpak_prompt_row;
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
ensure_appearance_css (void)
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
        "button.turtle-swatch-btn {"
        "  min-width: 28px;"
        "  min-height: 28px;"
        "  padding: 2px;"
        "  border-radius: 9999px;"
        "}"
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
    double radius = MIN (cx, cy) - 1.5;

    cairo_save (cr);
    cairo_arc (cr, cx, cy, radius, 0, 2.0 * G_PI);
    cairo_clip (cr);

    if (data->kind == SWATCH_CUSTOM && !data->selected) {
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
        cairo_arc (cr, cx, cy, radius - 2.3, 0, 2.0 * G_PI);
        cairo_set_source_rgba (cr, 0.0, 0.0, 0.0, 0.45);
        cairo_set_line_width (cr, 1.8);
        cairo_stroke (cr);

        cairo_arc (cr, cx, cy, radius - 0.5, 0, 2.0 * G_PI);
        cairo_set_source_rgba (cr, 1.0, 1.0, 1.0, 0.95);
        cairo_set_line_width (cr, 2.0);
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

static gboolean
app_css_enabled (CcTurtleAppearance *self)
{
    if (self->tint_settings == NULL)
        return FALSE;
    if (!cc_turtle_settings_has_key (self->tint_settings, "app-css"))
        return TRUE;
    return g_settings_get_boolean (self->tint_settings, "app-css");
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
static gboolean
flatpak_gtk4_access_set (gboolean allowed, GError **error)
{
    g_autoptr(GKeyFile) keyfile = g_key_file_new ();
    g_autoptr(GError) load_error = NULL;
    g_autofree char *path = flatpak_global_override_path ();
    g_autofree char *dir = g_path_get_dirname (path);
    g_auto(GStrv) filesystems = NULL;
    g_autoptr(GPtrArray) kept = g_ptr_array_new ();

    /* A file that can't be read must not be replaced. */
    if (!g_key_file_load_from_file (keyfile, path, G_KEY_FILE_KEEP_COMMENTS, &load_error) &&
        !g_error_matches (load_error, G_FILE_ERROR, G_FILE_ERROR_NOENT)) {
        g_propagate_error (error, g_steal_pointer (&load_error));
        return FALSE;
    }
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

    if (g_mkdir_with_parents (dir, 0755) != 0) {
        g_set_error_literal (error, G_FILE_ERROR, g_file_error_from_errno (errno), g_strerror (errno));
        return FALSE;
    }
    return g_key_file_save_to_file (keyfile, path, error);
}

typedef struct {
    ColorMode mode;
    GdkRGBA accent;
    guint intensity;
    gboolean dark;
} ModePreviewData;

static void
cairo_rounded_rect (cairo_t *cr, double x, double y, double w, double h, double r)
{
    r = MIN (r, MIN (w, h) / 2.0);
    cairo_new_sub_path (cr);
    cairo_arc (cr, x + w - r, y + r, r, -G_PI / 2.0, 0.0);
    cairo_arc (cr, x + w - r, y + h - r, r, 0.0, G_PI / 2.0);
    cairo_arc (cr, x + r, y + h - r, r, G_PI / 2.0, G_PI);
    cairo_arc (cr, x + r, y + r, r, G_PI, 3.0 * G_PI / 2.0);
    cairo_close_path (cr);
}

static void
mix_rgb (double br, double bg, double bb,
         double tr, double tg, double tb,
         double t,
         double *out_r, double *out_g, double *out_b)
{
    *out_r = br + (tr - br) * t;
    *out_g = bg + (tg - bg) * t;
    *out_b = bb + (tb - bb) * t;
}

static void
draw_color_mode_preview (GtkDrawingArea *area,
                         cairo_t        *cr,
                         int             width,
                         int             height,
                         gpointer        user_data)
{
    static const double DARK_WIN_MIX[4]  = { 0.18, 0.26, 0.35, 0.44 };
    static const double LIGHT_WIN_MIX[4] = { 0.14, 0.22, 0.31, 0.40 };
    static const double DOCK_MIX[4]      = { 0.34, 0.44, 0.54, 0.64 };

    const ModePreviewData *data = user_data;
    gboolean tint_shell = data->mode != COLOR_MODE_ACCENT;
    gboolean tint_apps = data->mode == COLOR_MODE_SHELL_AND_APPS;
    gboolean dark = data->dark;
    guint idx = MIN (data->intensity, 3u);
    double ar = data->accent.red;
    double ag = data->accent.green;
    double ab = data->accent.blue;
    double w = (double) width;
    double h = (double) height;
    double card_r = 6.0;
    double top_h;
    double win_x, win_y, win_w, win_h, win_r, sb_w;
    double dock_x, dock_y, dock_w, dock_h, dock_r;
    double r, g, b;
    cairo_pattern_t *bg_pat;

    if (width <= 4 || height <= 4)
        return;

    /* Clip entire illustration to the rounded preview card. */
    cairo_save (cr);
    cairo_rounded_rect (cr, 0.0, 0.0, w, h, card_r);
    cairo_clip (cr);

    /* 1. Neutral desktop backdrop gradient. */
    bg_pat = cairo_pattern_create_linear (0.0, 0.0, w, h);
    if (dark) {
        cairo_pattern_add_color_stop_rgb (bg_pat, 0.0, 0.11, 0.12, 0.145);
        cairo_pattern_add_color_stop_rgb (bg_pat, 1.0, 0.16, 0.17, 0.205);
    } else {
        cairo_pattern_add_color_stop_rgb (bg_pat, 0.0, 0.79, 0.82, 0.87);
        cairo_pattern_add_color_stop_rgb (bg_pat, 1.0, 0.86, 0.88, 0.92);
    }
    cairo_set_source (cr, bg_pat);
    cairo_paint (cr);
    cairo_pattern_destroy (bg_pat);

    /* Subtle top bar with Turtle's centered workspace dots. */
    top_h = floor (h * 0.11);
    cairo_set_source_rgba (cr, 0.08, 0.08, 0.10, dark ? 0.34 : 0.14);
    cairo_rectangle (cr, 0.0, 0.0, w, top_h);
    cairo_fill (cr);

    {
        double cy = top_h / 2.0;
        double cx = w / 2.0;
        cairo_set_source_rgba (cr, 1.0, 1.0, 1.0, dark ? 0.72 : 0.85);
        cairo_rounded_rect (cr, cx - 9.0, cy - 1.3, 7.5, 2.6, 1.3);
        cairo_fill (cr);
        cairo_set_source_rgba (cr, 1.0, 1.0, 1.0, dark ? 0.35 : 0.45);
        cairo_arc (cr, cx + 2.5, cy, 1.3, 0.0, 2.0 * G_PI);
        cairo_fill (cr);
        cairo_arc (cr, cx + 7.0, cy, 1.3, 0.0, 2.0 * G_PI);
        cairo_fill (cr);
    }

    /* 2. Miniature app window (neutral in Accent Only / Shell; tinted in Shell & Apps). */
    win_w = floor (w * 0.78);
    win_h = floor (h * 0.54);
    win_x = floor ((w - win_w) / 2.0);
    win_y = floor (top_h + h * 0.06);
    win_r = 5.5;
    sb_w = floor (win_w * 0.31);

    /* Window drop shadow. */
    cairo_rounded_rect (cr, win_x - 0.5, win_y + 1.8, win_w + 1.0, win_h + 0.8, win_r + 0.5);
    cairo_set_source_rgba (cr, 0.0, 0.0, 0.0, dark ? 0.32 : 0.15);
    cairo_fill (cr);

    cairo_save (cr);
    cairo_rounded_rect (cr, win_x, win_y, win_w, win_h, win_r);
    cairo_clip (cr);

    /* Main window body fill. */
    if (dark) {
        if (tint_apps)
            mix_rgb (0.145, 0.145, 0.165, ar, ag, ab, DARK_WIN_MIX[idx], &r, &g, &b);
        else { r = 0.145; g = 0.145; b = 0.165; }
    } else {
        if (tint_apps)
            mix_rgb (0.98, 0.98, 0.99, ar, ag, ab, LIGHT_WIN_MIX[idx], &r, &g, &b);
        else { r = 0.98; g = 0.98; b = 0.99; }
    }
    cairo_set_source_rgb (cr, r, g, b);
    cairo_paint (cr);

    /* Window sidebar fill. */
    if (dark) {
        if (tint_apps)
            mix_rgb (0.185, 0.185, 0.21, ar, ag, ab, MIN (0.58, DARK_WIN_MIX[idx] * 1.25), &r, &g, &b);
        else { r = 0.185; g = 0.185; b = 0.21; }
    } else {
        if (tint_apps)
            mix_rgb (0.91, 0.91, 0.93, ar, ag, ab, MIN (0.52, LIGHT_WIN_MIX[idx] * 1.25), &r, &g, &b);
        else { r = 0.91; g = 0.91; b = 0.93; }
    }
    cairo_set_source_rgb (cr, r, g, b);
    cairo_rectangle (cr, win_x, win_y, sb_w, win_h);
    cairo_fill (cr);

    /* Sidebar divider. */
    cairo_set_source_rgba (cr, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0, 0.09);
    cairo_rectangle (cr, win_x + sb_w - 0.5, win_y, 1.0, win_h);
    cairo_fill (cr);

    /* Sidebar placeholder rows. */
    for (int i = 0; i < 3; i++) {
        double ry = win_y + 10.0 + i * 11.5;
        double rx = win_x + 5.0;
        double rw = sb_w - 10.0;
        if (i == 0) {
            cairo_rounded_rect (cr, rx, ry - 1.5, rw, 8.0, 2.5);
            cairo_set_source_rgba (cr, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0,
                                   dark ? 0.14 : 0.09);
            cairo_fill (cr);
        }
        cairo_rounded_rect (cr, rx + 2.5, ry + 1.0, rw * (i == 0 ? 0.62 : 0.52), 3.0, 1.5);
        cairo_set_source_rgba (cr, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0,
                               i == 0 ? (dark ? 0.45 : 0.40) : (dark ? 0.22 : 0.20));
        cairo_fill (cr);
    }

    /* Right content pane: subtle close dot + settings card with accent switch & slider. */
    {
        double px = win_x + sb_w;
        double pw = win_w - sb_w;
        double cx = px + 6.5;
        double cy = win_y + 10.5;
        double cw = pw - 13.0;
        double ch = win_h - 17.5;

        /* Tiny headerbar close dot. */
        cairo_arc (cr, win_x + win_w - 6.5, win_y + 5.5, 2.0, 0.0, 2.0 * G_PI);
        cairo_set_source_rgba (cr, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0, 0.18);
        cairo_fill (cr);

        /* Inner settings card. */
        if (dark) {
            if (tint_apps)
                mix_rgb (0.215, 0.215, 0.245, ar, ag, ab, DARK_WIN_MIX[idx] * 0.92, &r, &g, &b);
            else { r = 0.215; g = 0.215; b = 0.245; }
        } else {
            if (tint_apps)
                mix_rgb (1.0, 1.0, 1.0, ar, ag, ab, LIGHT_WIN_MIX[idx] * 0.52, &r, &g, &b);
            else { r = 1.0; g = 1.0; b = 1.0; }
        }
        cairo_rounded_rect (cr, cx, cy, cw, ch, 4.0);
        cairo_set_source_rgb (cr, r, g, b);
        cairo_fill_preserve (cr);
        cairo_set_source_rgba (cr, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0, 0.08);
        cairo_set_line_width (cr, 0.8);
        cairo_stroke (cr);

        /* Row 1 inside card: label bar + active accent switch. */
        {
            double row1_y = cy + ch * 0.29;
            double sw_w = 17.0;
            double sw_h = 9.0;
            double sw_x = cx + cw - sw_w - 5.0;
            double sw_y = row1_y - sw_h / 2.0;

            cairo_rounded_rect (cr, cx + 5.5, row1_y - 1.6, cw * 0.42, 3.2, 1.6);
            cairo_set_source_rgba (cr, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0, 0.34);
            cairo_fill (cr);

            cairo_rounded_rect (cr, sw_x, sw_y, sw_w, sw_h, sw_h / 2.0);
            cairo_set_source_rgb (cr, ar, ag, ab);
            cairo_fill (cr);

            cairo_arc (cr, sw_x + sw_w - sw_h / 2.0, row1_y, sw_h * 0.34, 0.0, 2.0 * G_PI);
            cairo_set_source_rgb (cr, 1.0, 1.0, 1.0);
            cairo_fill (cr);
        }

        /* Row divider inside card. */
        cairo_set_source_rgba (cr, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0, 0.07);
        cairo_rectangle (cr, cx + 4.0, cy + ch * 0.54, cw - 8.0, 0.8);
        cairo_fill (cr);

        /* Row 2 inside card: label bar + accent slider. */
        {
            double row2_y = cy + ch * 0.77;
            double tr_w = cw * 0.42;
            double tr_h = 2.8;
            double tr_x = cx + cw - tr_w - 5.0;
            double tr_y = row2_y - tr_h / 2.0;
            double fill_w = tr_w * 0.62;

            cairo_rounded_rect (cr, cx + 5.5, row2_y - 1.5, cw * 0.32, 3.0, 1.5);
            cairo_set_source_rgba (cr, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0, 0.28);
            cairo_fill (cr);

            /* Slider trough. */
            cairo_rounded_rect (cr, tr_x, tr_y, tr_w, tr_h, tr_h / 2.0);
            cairo_set_source_rgba (cr, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0, 0.16);
            cairo_fill (cr);

            /* Slider accent fill. */
            cairo_rounded_rect (cr, tr_x, tr_y, fill_w, tr_h, tr_h / 2.0);
            cairo_set_source_rgb (cr, ar, ag, ab);
            cairo_fill (cr);

            /* Slider thumb. */
            cairo_arc (cr, tr_x + fill_w, row2_y, 3.1, 0.0, 2.0 * G_PI);
            cairo_set_source_rgb (cr, 0.98, 0.98, 0.99);
            cairo_fill_preserve (cr);
            cairo_set_source_rgba (cr, 0.0, 0.0, 0.0, 0.25);
            cairo_set_line_width (cr, 0.7);
            cairo_stroke (cr);
        }
    }
    cairo_restore (cr);

    /* Crisp window outline. */
    cairo_rounded_rect (cr, win_x + 0.5, win_y + 0.5, win_w - 1.0, win_h - 1.0, win_r);
    if (tint_apps) {
        mix_rgb (dark ? 0.55 : 0.35, dark ? 0.55 : 0.35, dark ? 0.60 : 0.40, ar, ag, ab, 0.55, &r, &g, &b);
        cairo_set_source_rgba (cr, r, g, b, dark ? 0.38 : 0.32);
    } else {
        cairo_set_source_rgba (cr, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0,
                               dark ? 0.13 : 0.12);
    }
    cairo_set_line_width (cr, 1.0);
    cairo_stroke (cr);

    /* 3. Floating bottom dock (neutral in Accent Only; tinted in Shell & Shell & Apps). */
    dock_w = floor (w * 0.58);
    dock_h = floor (h * 0.20);
    dock_x = floor ((w - dock_w) / 2.0);
    dock_y = floor (h - dock_h - 5.5);
    dock_r = 6.5;

    /* Dock shadow. */
    cairo_rounded_rect (cr, dock_x - 0.5, dock_y + 1.5, dock_w + 1.0, dock_h + 0.8, dock_r + 0.5);
    cairo_set_source_rgba (cr, 0.0, 0.0, 0.0, 0.28);
    cairo_fill (cr);

    /* Dock pill fill & border. */
    cairo_rounded_rect (cr, dock_x, dock_y, dock_w, dock_h, dock_r);
    if (tint_shell) {
        mix_rgb (0.11, 0.11, 0.13, ar, ag, ab, DOCK_MIX[idx], &r, &g, &b);
        cairo_set_source_rgba (cr, r, g, b, 0.96);
    } else {
        cairo_set_source_rgba (cr, 0.12, 0.12, 0.14, 0.92);
    }
    cairo_fill_preserve (cr);
    if (tint_shell) {
        mix_rgb (0.95, 0.95, 0.98, ar, ag, ab, 0.58, &r, &g, &b);
        cairo_set_source_rgba (cr, r, g, b, 0.65);
    } else {
        cairo_set_source_rgba (cr, 1.0, 1.0, 1.0, 0.22);
    }
    cairo_set_line_width (cr, 1.1);
    cairo_stroke (cr);

    /* 4 dock app icons + 2 accent running indicator dots. */
    {
        const int n_icons = 4;
        double icon_sz = floor (dock_h * 0.52);
        double gap = (dock_w - n_icons * icon_sz) / (n_icons + 1);
        double iy = dock_y + (dock_h - icon_sz) / 2.0 - 1.2;

        for (int i = 0; i < n_icons; i++) {
            double ix = dock_x + gap + i * (icon_sz + gap);

            cairo_rounded_rect (cr, ix, iy, icon_sz, icon_sz, 2.6);
            cairo_set_source_rgba (cr, 1.0, 1.0, 1.0, (i == 0 || i == 2) ? 0.34 : 0.22);
            cairo_fill (cr);

            if (i == 0 || i == 2) {
                double dot_w = 5.0;
                double dot_h = 2.0;
                cairo_rounded_rect (cr, ix + (icon_sz - dot_w) / 2.0,
                                    dock_y + dock_h - 3.6, dot_w, dot_h, 1.0);
                cairo_set_source_rgb (cr, ar, ag, ab);
                cairo_fill (cr);
            }
        }
    }

    /* Subtle outer hairline around the preview card. */
    cairo_rounded_rect (cr, 0.5, 0.5, w - 1.0, h - 1.0, card_r);
    cairo_set_source_rgba (cr, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0, dark ? 1.0 : 0.0,
                           dark ? 0.12 : 0.14);
    cairo_set_line_width (cr, 1.0);
    cairo_stroke (cr);

    cairo_restore (cr);
}

/* ---- Unified Color swatches & 3-step Color Mode ------------------------- */

static void sync_color_visibility (CcTurtleAppearance *self);

static GdkRGBA
active_accent_rgba (CcTurtleAppearance *self)
{
    GdkRGBA fallback = { 0.2078f, 0.5176f, 0.8941f, 1.0f };
    g_autofree char *source = NULL;

    if (self->tint_settings == NULL)
        return fallback;

    source = g_settings_get_string (self->tint_settings, "color-source");

    if (g_strcmp0 (source, "custom") == 0)
        return rgba_for_hct_hue (g_settings_get_int (self->tint_settings, "custom-hue"));

    if (g_strcmp0 (source, "gnome") == 0) {
        g_autofree char *accent = self->interface_settings != NULL
            ? g_settings_get_string (self->interface_settings, "accent-color") : NULL;
        for (gsize i = 0; i < G_N_ELEMENTS (GNOME_ACCENTS); i++) {
            if (g_strcmp0 (GNOME_ACCENTS[i].id, accent) == 0) {
                GdkRGBA c;
                if (gdk_rgba_parse (&c, GNOME_ACCENTS[i].hex))
                    return c;
            }
        }
        return fallback;
    }

    {
        g_auto(GStrv) seeds = g_settings_get_strv (self->tint_settings, "extracted-seeds");
        guint count = g_strv_length (seeds);
        int idx = g_settings_get_int (self->tint_settings, "seed-index");

        if (count > 0) {
            GdkRGBA c;
            if (idx < 0 || (guint) idx >= count)
                idx = 0;
            if (gdk_rgba_parse (&c, seeds[idx]))
                return c;
        }
    }

    return fallback;
}

static guint
active_intensity_index (CcTurtleAppearance *self)
{
    g_autofree char *val = NULL;

    if (self->tint_settings == NULL)
        return 1;
    val = g_settings_get_string (self->tint_settings, "intensity");
    return find_choice_index (TINT_INTENSITIES, G_N_ELEMENTS (TINT_INTENSITIES), val, 1);
}

static ColorMode
current_color_mode (CcTurtleAppearance *self)
{
    if (!tint_enabled (self))
        return COLOR_MODE_ACCENT;
    if (self->tint_settings != NULL &&
        cc_turtle_settings_has_key (self->tint_settings, "apps") &&
        g_settings_get_boolean (self->tint_settings, "apps"))
        return COLOR_MODE_SHELL_AND_APPS;
    return COLOR_MODE_SHELL;
}

static gboolean
is_dark_style (CcTurtleAppearance *self)
{
    if (self->interface_settings != NULL) {
        g_autofree char *scheme = g_settings_get_string (self->interface_settings, "color-scheme");
        if (g_strcmp0 (scheme, "prefer-dark") == 0)
            return TRUE;
        if (g_strcmp0 (scheme, "default") == 0 || g_strcmp0 (scheme, "prefer-light") == 0)
            return FALSE;
    }
    return adw_style_manager_get_dark (adw_style_manager_get_default ());
}

static void
sync_mode_previews (CcTurtleAppearance *self)
{
    GdkRGBA accent = active_accent_rgba (self);
    guint intensity = active_intensity_index (self);
    gboolean dark = is_dark_style (self);

    for (int i = 0; i < N_COLOR_MODES; i++) {
        GtkWidget *area = self->mode_areas[i];
        ModePreviewData *data;

        if (area == NULL)
            continue;
        data = g_object_get_data (G_OBJECT (area), "turtle-mode-preview");
        if (data == NULL)
            continue;
        data->accent = accent;
        data->intensity = intensity;
        data->dark = dark;
        gtk_widget_queue_draw (area);
    }
}

static void
show_flatpak_restart_dialog (CcTurtleAppearance *self)
{
    AdwDialog *dialog;

    if (self->panel == NULL)
        return;

    dialog = adw_alert_dialog_new (_("Restart Flatpak Apps"),
                                   _("Open Flatpak apps need to be restarted before they pick up the new colors."));
    adw_alert_dialog_add_response (ADW_ALERT_DIALOG (dialog), "ok", _("_OK"));
    adw_alert_dialog_set_default_response (ADW_ALERT_DIALOG (dialog), "ok");
    adw_alert_dialog_set_close_response (ADW_ALERT_DIALOG (dialog), "ok");
    adw_dialog_present (dialog, GTK_WIDGET (self->panel));
}

/* Changes the access and tells the user how it went. */
static void
change_flatpak_access (CcTurtleAppearance *self, gboolean allowed)
{
    g_autoptr(GError) error = NULL;
    AdwDialog *dialog;

    if (flatpak_gtk4_access_set (allowed, &error)) {
        if (allowed)
            show_flatpak_restart_dialog (self);
        return;
    }

    g_message ("Could not change the Flatpak override: %s", error->message);
    if (self->panel == NULL)
        return;
    dialog = adw_alert_dialog_new (_("Couldn’t Change Flatpak Apps"), error->message);
    adw_alert_dialog_add_response (ADW_ALERT_DIALOG (dialog), "ok", _("_OK"));
    adw_alert_dialog_set_default_response (ADW_ALERT_DIALOG (dialog), "ok");
    adw_alert_dialog_set_close_response (ADW_ALERT_DIALOG (dialog), "ok");
    adw_dialog_present (dialog, GTK_WIDGET (self->panel));
}

static void
on_color_mode_toggled (GtkToggleButton *btn, CcTurtleAppearance *self)
{
    ColorMode mode;

    if (self->updating || self->tint_settings == NULL || !gtk_toggle_button_get_active (btn))
        return;

    mode = (ColorMode) GPOINTER_TO_INT (g_object_get_data (G_OBJECT (btn), "color-mode"));
    self->updating = TRUE;
    if (mode == COLOR_MODE_ACCENT) {
        g_settings_set_boolean (self->tint_settings, "enabled", FALSE);
    } else {
        if (cc_turtle_settings_has_key (self->tint_settings, "apps"))
            g_settings_set_boolean (self->tint_settings, "apps",
                                    mode == COLOR_MODE_SHELL_AND_APPS);
        g_settings_set_boolean (self->tint_settings, "enabled", TRUE);
    }
    self->updating = FALSE;
    sync_color_visibility (self);
}

static void
on_wallpaper_swatch_clicked (GtkButton *button, CcTurtleAppearance *self)
{
    int idx = GPOINTER_TO_INT (g_object_get_data (G_OBJECT (button), "seed-index"));

    if (self->tint_settings != NULL) {
        g_settings_set_string (self->tint_settings, "color-source", "wallpaper");
        g_settings_set_int (self->tint_settings, "seed-index", idx);
    }
}

static void
on_gnome_swatch_clicked (GtkButton *button, CcTurtleAppearance *self)
{
    const char *accent = g_object_get_data (G_OBJECT (button), "gnome-accent");

    if (accent == NULL || self->tint_settings == NULL)
        return;

    if (self->interface_settings != NULL)
        g_settings_set_string (self->interface_settings, "accent-color", accent);
    g_settings_set_string (self->tint_settings, "color-source", "gnome");
}

static void
on_custom_swatch_clicked (CcTurtleAppearance *self)
{
    if (self->tint_settings != NULL)
        g_settings_set_string (self->tint_settings, "color-source", "custom");
}

static void
sync_hue (CcTurtleAppearance *self)
{
    g_autofree char *source = NULL;
    int hue;

    if (self->tint_settings == NULL || self->hue_adjustment == NULL)
        return;

    source = g_settings_get_string (self->tint_settings, "color-source");
    hue = g_settings_get_int (self->tint_settings, "custom-hue");

    self->updating = TRUE;
    gtk_adjustment_set_value (self->hue_adjustment, (double) hue);
    self->updating = FALSE;

    self->custom_swatch.kind = SWATCH_CUSTOM;
    self->custom_swatch.color = rgba_for_hct_hue (hue);
    self->custom_swatch.selected = (g_strcmp0 (source, "custom") == 0);
    if (self->custom_swatch_area != NULL)
        gtk_widget_queue_draw (self->custom_swatch_area);
}

static void
on_hue_changed (CcTurtleAppearance *self)
{
    g_autofree char *source = NULL;
    int hue;

    if (self->updating || self->tint_settings == NULL)
        return;

    hue = CLAMP ((int) (gtk_adjustment_get_value (self->hue_adjustment) + 0.5), 0, 360);
    source = g_settings_get_string (self->tint_settings, "color-source");
    if (g_strcmp0 (source, "custom") != 0)
        g_settings_set_string (self->tint_settings, "color-source", "custom");
    if (g_settings_get_int (self->tint_settings, "custom-hue") != hue)
        g_settings_set_int (self->tint_settings, "custom-hue", hue);

    self->custom_swatch.kind = SWATCH_CUSTOM;
    self->custom_swatch.color = rgba_for_hct_hue (hue);
    self->custom_swatch.selected = TRUE;
    if (self->custom_swatch_area != NULL)
        gtk_widget_queue_draw (self->custom_swatch_area);
    sync_mode_previews (self);
}

static GtkWidget *
make_swatch_button (SwatchData     *data,
                    GDestroyNotify  destroy,
                    const char     *tooltip,
                    GtkWidget     **area_out)
{
    GtkWidget *btn = gtk_button_new ();
    GtkWidget *area = gtk_drawing_area_new ();

    gtk_drawing_area_set_content_width (GTK_DRAWING_AREA (area), 26);
    gtk_drawing_area_set_content_height (GTK_DRAWING_AREA (area), 26);
    gtk_drawing_area_set_draw_func (GTK_DRAWING_AREA (area), draw_swatch, data, destroy);

    gtk_button_set_child (GTK_BUTTON (btn), area);
    gtk_widget_add_css_class (btn, "flat");
    gtk_widget_add_css_class (btn, "circular");
    gtk_widget_add_css_class (btn, "turtle-swatch-btn");
    if (tooltip != NULL) {
        gtk_widget_set_tooltip_text (btn, tooltip);
        gtk_accessible_update_property (GTK_ACCESSIBLE (btn),
                                        GTK_ACCESSIBLE_PROPERTY_LABEL, tooltip, -1);
    }
    if (area_out != NULL)
        *area_out = area;
    return btn;
}

static GtkWidget *
make_swatch_divider (void)
{
    GtkWidget *sep = gtk_separator_new (GTK_ORIENTATION_VERTICAL);

    gtk_widget_set_valign (sep, GTK_ALIGN_CENTER);
    gtk_widget_set_size_request (sep, -1, 18);
    gtk_widget_set_margin_start (sep, 3);
    gtk_widget_set_margin_end (sep, 3);
    return sep;
}

static void
rebuild_swatches (CcTurtleAppearance *self)
{
    g_auto(GStrv) seeds = NULL;
    g_autofree char *source = NULL;
    g_autofree char *gnome_accent = NULL;
    gboolean is_wallpaper;
    gboolean is_gnome;
    gboolean is_custom;
    GtkWidget *child;
    GtkWidget *custom_btn;
    int selected;
    int hue;
    guint count;

    if (self->swatch_wrap == NULL || self->tint_settings == NULL)
        return;

    self->custom_swatch_area = NULL;
    while ((child = gtk_widget_get_first_child (self->swatch_wrap)) != NULL)
        adw_wrap_box_remove (ADW_WRAP_BOX (self->swatch_wrap), child);

    seeds = g_settings_get_strv (self->tint_settings, "extracted-seeds");
    source = g_settings_get_string (self->tint_settings, "color-source");
    gnome_accent = self->interface_settings != NULL
        ? g_settings_get_string (self->interface_settings, "accent-color") : g_strdup ("blue");
    is_wallpaper = (g_strcmp0 (source, "wallpaper") == 0);
    is_gnome = (g_strcmp0 (source, "gnome") == 0);
    is_custom = (g_strcmp0 (source, "custom") == 0);
    count = g_strv_length (seeds);
    selected = g_settings_get_int (self->tint_settings, "seed-index");
    hue = g_settings_get_int (self->tint_settings, "custom-hue");

    /* 1. Wallpaper swatches first, followed by a divider. */
    if (count > 0) {
        if (selected < 0 || (guint) selected >= count)
            selected = 0;

        for (guint i = 0; i < count; i++) {
            SwatchData *data = g_new0 (SwatchData, 1);
            g_autofree char *tooltip = g_strdup_printf (_("Wallpaper Color %u"), i + 1);
            GtkWidget *btn;

            data->kind = SWATCH_SOLID;
            if (!gdk_rgba_parse (&data->color, seeds[i]))
                data->color = (GdkRGBA) { 0.26, 0.52, 0.96, 1.0 };
            data->selected = is_wallpaper && ((int) i == selected);

            btn = make_swatch_button (data, g_free, tooltip, NULL);
            g_object_set_data (G_OBJECT (btn), "seed-index", GINT_TO_POINTER ((int) i));
            g_signal_connect (btn, "clicked", G_CALLBACK (on_wallpaper_swatch_clicked), self);
            adw_wrap_box_append (ADW_WRAP_BOX (self->swatch_wrap), btn);
        }

        adw_wrap_box_append (ADW_WRAP_BOX (self->swatch_wrap), make_swatch_divider ());
    }

    /* 2. Stock GNOME accent presets (includes Slate). */
    for (gsize i = 0; i < G_N_ELEMENTS (GNOME_ACCENTS); i++) {
        SwatchData *data = g_new0 (SwatchData, 1);
        GtkWidget *btn;

        data->kind = SWATCH_SOLID;
        gdk_rgba_parse (&data->color, GNOME_ACCENTS[i].hex);
        data->selected = is_gnome && (g_strcmp0 (gnome_accent, GNOME_ACCENTS[i].id) == 0);

        btn = make_swatch_button (data, g_free, _(GNOME_ACCENTS[i].label), NULL);
        g_object_set_data (G_OBJECT (btn), "gnome-accent", (gpointer) GNOME_ACCENTS[i].id);
        g_signal_connect (btn, "clicked", G_CALLBACK (on_gnome_swatch_clicked), self);
        adw_wrap_box_append (ADW_WRAP_BOX (self->swatch_wrap), btn);
    }

    /* 3. Divider + Custom color swatch (selecting reveals Custom Hue below). */
    adw_wrap_box_append (ADW_WRAP_BOX (self->swatch_wrap), make_swatch_divider ());

    self->custom_swatch.kind = SWATCH_CUSTOM;
    self->custom_swatch.color = rgba_for_hct_hue (hue);
    self->custom_swatch.selected = is_custom;
    custom_btn = make_swatch_button (&self->custom_swatch, NULL, _("Custom Color"),
                                     &self->custom_swatch_area);
    g_signal_connect_object (custom_btn, "clicked",
                             G_CALLBACK (on_custom_swatch_clicked), self,
                             G_CONNECT_SWAPPED);
    adw_wrap_box_append (ADW_WRAP_BOX (self->swatch_wrap), custom_btn);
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

static void
on_enable_flatpak_prompt_clicked (CcTurtleAppearance *self)
{
    change_flatpak_access (self, TRUE);
    sync_color_visibility (self);
}

static void
sync_color_visibility (CcTurtleAppearance *self)
{
    g_autofree char *source = self->tint_settings != NULL
        ? g_settings_get_string (self->tint_settings, "color-source") : NULL;
    gboolean is_custom = g_strcmp0 (source, "custom") == 0;
    ColorMode mode = current_color_mode (self);
    gboolean enabled = mode != COLOR_MODE_ACCENT;
    gboolean apps = mode == COLOR_MODE_SHELL_AND_APPS;
    gboolean css = app_css_enabled (self);
    gboolean flatpak = flatpak_gtk4_access_get ();
    gboolean was_updating = self->updating;

    if (self->hue_row != NULL)
        gtk_widget_set_visible (self->hue_row, is_custom);

    if (self->mode_buttons[mode] != NULL) {
        self->updating = TRUE;
        gtk_toggle_button_set_active (GTK_TOGGLE_BUTTON (self->mode_buttons[mode]), TRUE);
        self->updating = was_updating;
    }

    if (self->mode_row != NULL) {
        const char *subtitle;

        if (mode == COLOR_MODE_ACCENT)
            subtitle = _("Buttons, toggles, and selections only");
        else if (mode == COLOR_MODE_SHELL)
            subtitle = _("Accent plus tinted dock, popups, and overview");
        else if (!css)
            subtitle = _("Accent plus tinted shell (GTK 4 stylesheet override off)");
        else
            subtitle = _("Accent plus tinted shell and supported app windows");
        cc_content_row_set_subtitle (CC_CONTENT_ROW (self->mode_row), subtitle);
    }

    if (self->tint_intensity_row != NULL)
        gtk_widget_set_visible (self->tint_intensity_row, enabled);

    if (self->tint_flatpak_prompt_row != NULL)
        gtk_widget_set_visible (self->tint_flatpak_prompt_row, apps && css && !flatpak);

    /* Turtle's unified Color group replaces GNOME's stock Accent Color group. */
    if (self->accent_group != NULL)
        gtk_widget_set_visible (self->accent_group, self->tint_settings == NULL);
}

static void
on_tint_setting_changed (GSettings *settings, const char *key, CcTurtleAppearance *self)
{
    if (g_strcmp0 (key, "extracted-seeds") == 0 ||
        g_strcmp0 (key, "seed-index") == 0 ||
        g_strcmp0 (key, "color-source") == 0) {
        rebuild_swatches (self);
        sync_hue (self);
        sync_color_visibility (self);
        sync_mode_previews (self);
    } else if (g_strcmp0 (key, "custom-hue") == 0) {
        sync_hue (self);
        sync_mode_previews (self);
    } else if (g_strcmp0 (key, "intensity") == 0) {
        sync_tint_intensity (self);
        sync_mode_previews (self);
    } else if (g_strcmp0 (key, "enabled") == 0 ||
               g_strcmp0 (key, "apps") == 0 ||
               g_strcmp0 (key, "app-css") == 0) {
        sync_color_visibility (self);
    }
}

static void
on_interface_accent_changed (CcTurtleAppearance *self)
{
    g_autofree char *source = self->tint_settings != NULL
        ? g_settings_get_string (self->tint_settings, "color-source") : NULL;

    if (g_strcmp0 (source, "gnome") == 0) {
        rebuild_swatches (self);
        sync_mode_previews (self);
    }
}

static void
on_style_dark_changed (CcTurtleAppearance *self)
{
    sync_mode_previews (self);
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
    if (w->background_opacity_row != NULL)
        gtk_widget_set_visible (w->background_opacity_row, transparent);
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
    if (w->flatpak_switch_row != NULL)
        gtk_widget_set_visible (w->flatpak_switch_row, app_css_enabled (self));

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

static void
on_advanced_flatpak_toggled (AdwSwitchRow *row, GParamSpec *pspec, CcTurtleAppearance *self)
{
    gboolean wanted = adw_switch_row_get_active (row);

    if (wanted == flatpak_gtk4_access_get ())
        return;
    change_flatpak_access (self, wanted);
    sync_color_visibility (self);
    /* Back to what it is, if that failed. */
    adw_switch_row_set_active (row, flatpak_gtk4_access_get ());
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
    adw_preferences_group_add (group, expander);

    /* Not under Live Blur: they are used without it too. */
    w->background_opacity_row = cc_turtle_scale_row_new (blur, "dock-background-opacity",
                                                         _("Background Opacity"), NULL,
                                                         0, 1, 0.01, CC_TURTLE_UNIT_PERCENT);
    adw_preferences_group_add (group, w->background_opacity_row);
    w->background_color_row = color_row_new (blur, "dock-background-color", _("Background Color"));
    adw_preferences_group_add (group, w->background_color_row);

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

/* App Styling Compatibility: the GTK 4 user CSS & Flatpak overrides. */
static void
add_app_compat_group (CcTurtleAppearance *self, AdwPreferencesPage *page, AdvancedWidgets *w)
{
    GSettings *tint = self->tint_settings;
    AdwPreferencesGroup *group;
    GtkWidget *flatpak_row;

    group = cc_turtle_group_new (page, _("App Styling Compatibility"),
                                 _("GTK 4 and libadwaita apps use a user stylesheet for exact wallpaper or custom accents and tinted window backgrounds"));

    if (cc_turtle_settings_has_key (tint, "app-css")) {
        adw_preferences_group_add (group,
                                   cc_turtle_switch_row_new (tint, "app-css",
                                                             _("GTK 4 Stylesheet Override"),
                                                             _("Manage ~/.config/gtk-4.0/turtle-colors.css automatically")));
    }

    flatpak_row = adw_switch_row_new ();
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (flatpak_row), _("Include Flatpak Apps"));
    adw_action_row_set_subtitle (ADW_ACTION_ROW (flatpak_row),
                                 _("Allow Flatpak apps read-only access to ~/.config/gtk-4.0 (restart open apps)"));
    adw_switch_row_set_active (ADW_SWITCH_ROW (flatpak_row), flatpak_gtk4_access_get ());
    g_signal_connect_object (flatpak_row, "notify::active",
                             G_CALLBACK (on_advanced_flatpak_toggled), self, 0);
    w->flatpak_switch_row = flatpak_row;
    adw_preferences_group_add (group, flatpak_row);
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

static AdwNavigationPage *
make_advanced_subpage (CcTurtleAppearance *self, const char *title, AdvancedWidgets **out_widgets)
{
    AdwPreferencesPage *page;
    AdwNavigationPage *nav_page = cc_turtle_subpage_new (title, &page);
    AdvancedWidgets *w = g_new0 (AdvancedWidgets, 1);

    w->owner = self;
    g_object_set_data_full (G_OBJECT (nav_page), "turtle-advanced-widgets", w, g_free);
    g_object_set_data (G_OBJECT (nav_page), "turtle-advanced-page", page);
    if (out_widgets != NULL)
        *out_widgets = w;
    return nav_page;
}

static void
finish_advanced_subpage (CcTurtleAppearance *self, AdwNavigationPage *nav_page, AdvancedWidgets *w)
{
    if (self->blur_settings != NULL)
        g_signal_connect_object (self->blur_settings, "changed",
                                 G_CALLBACK (on_advanced_setting_changed), nav_page, 0);
    if (self->tint_settings != NULL)
        g_signal_connect_object (self->tint_settings, "changed",
                                 G_CALLBACK (on_advanced_setting_changed), nav_page, 0);
    if (self->turtle_settings != NULL)
        g_signal_connect_object (self->turtle_settings, "changed",
                                 G_CALLBACK (on_advanced_setting_changed), nav_page, 0);
    sync_advanced_visibility (w);
    cc_panel_push_subpage (self->panel, nav_page);
}

static void
push_surfaces_subpage (CcTurtleAppearance *self)
{
    AdvancedWidgets *w;
    AdwNavigationPage *nav_page;
    AdwPreferencesPage *page;

    if (self->panel == NULL || self->blur_settings == NULL)
        return;

    nav_page = make_advanced_subpage (self, _("Surfaces & Effects"), &w);
    page = g_object_get_data (G_OBJECT (nav_page), "turtle-advanced-page");
    add_surfaces_group (self, page, w);
    finish_advanced_subpage (self, nav_page, w);
}

static void
push_tones_subpage (CcTurtleAppearance *self)
{
    AdvancedWidgets *w;
    AdwNavigationPage *nav_page;
    AdwPreferencesPage *page;

    if (self->panel == NULL || self->tint_settings == NULL)
        return;

    nav_page = make_advanced_subpage (self, _("Surface Tones"), &w);
    page = g_object_get_data (G_OBJECT (nav_page), "turtle-advanced-page");
    add_tones_group (self, page, w);
    /* Surface Tones was opened explicitly; keep its group visible even if
     * tinting is toggled off later, or sync normally. */
    w->tones_group = NULL;
    finish_advanced_subpage (self, nav_page, w);
}

static void
push_dimming_subpage (CcTurtleAppearance *self)
{
    AdvancedWidgets *w;
    AdwNavigationPage *nav_page;
    AdwPreferencesPage *page;

    if (self->panel == NULL || !cc_turtle_settings_has_key (self->turtle_settings, "dim-style"))
        return;

    nav_page = make_advanced_subpage (self, _("Background Window Dimming"), &w);
    page = g_object_get_data (G_OBJECT (nav_page), "turtle-advanced-page");
    add_dimming_group (self, page, w);
    finish_advanced_subpage (self, nav_page, w);
}

static void
push_seam_subpage (CcTurtleAppearance *self)
{
    AdvancedWidgets *w;
    AdwNavigationPage *nav_page;
    AdwPreferencesPage *page;

    if (self->panel == NULL || !cc_turtle_settings_has_key (self->tint_settings, "seam-tone"))
        return;

    nav_page = make_advanced_subpage (self, _("Workspace Seam"), &w);
    page = g_object_get_data (G_OBJECT (nav_page), "turtle-advanced-page");
    add_seam_group (self, page, w);
    finish_advanced_subpage (self, nav_page, w);
}

static void
push_compat_subpage (CcTurtleAppearance *self)
{
    AdvancedWidgets *w;
    AdwNavigationPage *nav_page;
    AdwPreferencesPage *page;

    if (self->panel == NULL || self->tint_settings == NULL)
        return;

    nav_page = make_advanced_subpage (self, _("App Styling"), &w);
    page = g_object_get_data (G_OBJECT (nav_page), "turtle-advanced-page");
    add_app_compat_group (self, page, w);
    finish_advanced_subpage (self, nav_page, w);
}

static GtkWidget *
make_hub_row (const char *icon_name, const char *title, const char *subtitle,
              GCallback callback, CcTurtleAppearance *self)
{
    GtkWidget *row = g_object_new (CC_TYPE_LIST_ROW,
                                   "icon-name", icon_name,
                                   "title", title,
                                   "subtitle", subtitle,
                                   "use-underline", TRUE,
                                   "show-arrow", TRUE,
                                   NULL);

    g_signal_connect_object (row, "activated", callback, self, G_CONNECT_SWAPPED);
    return row;
}

static void
sync_hub_tones_row (GSettings *settings, const char *key, GtkWidget *row)
{
    CcTurtleAppearance *self = g_object_get_data (G_OBJECT (row), "turtle-owner");

    if (self != NULL)
        gtk_widget_set_visible (row, tint_enabled (self));
}

void
cc_turtle_appearance_open_advanced (CcTurtleAppearance *self, const char *focus)
{
    AdwNavigationPage *nav_page;
    AdwPreferencesPage *page;
    AdwPreferencesGroup *group;

    g_return_if_fail (CC_IS_TURTLE_APPEARANCE (self));
    if (self->panel == NULL)
        return;

    /* Direct deep-links from Windows / Workspaces or CLI go straight to the
     * focused subpage instead of the hub. */
    if (g_strcmp0 (focus, "surfaces") == 0) {
        push_surfaces_subpage (self);
        return;
    }
    if (g_strcmp0 (focus, "tones") == 0) {
        push_tones_subpage (self);
        return;
    }
    if (g_strcmp0 (focus, "dimming") == 0) {
        push_dimming_subpage (self);
        return;
    }
    if (g_strcmp0 (focus, "seam") == 0) {
        push_seam_subpage (self);
        return;
    }
    if (g_strcmp0 (focus, "compat") == 0) {
        push_compat_subpage (self);
        return;
    }

    nav_page = cc_turtle_subpage_new (_("Shell Appearance"), &page);
    group = cc_turtle_group_new (page, NULL, NULL);

    if (self->blur_settings != NULL)
        adw_preferences_group_add (group,
                                   make_hub_row ("preferences-desktop-appearance-symbolic",
                                                 _("_Surfaces &amp; Effects"),
                                                 _("Live blur, borders, and drop shadows"),
                                                 G_CALLBACK (push_surfaces_subpage), self));

    if (self->tint_settings != NULL) {
        GtkWidget *tones_row = make_hub_row ("applications-graphics-symbolic",
                                             _("Surface _Tones"),
                                             _("Lightness of dock, popups, and overview"),
                                             G_CALLBACK (push_tones_subpage), self);
        g_object_set_data (G_OBJECT (tones_row), "turtle-owner", self);
        gtk_widget_set_visible (tones_row, tint_enabled (self));
        g_signal_connect_object (self->tint_settings, "changed::enabled",
                                 G_CALLBACK (sync_hub_tones_row), tones_row, 0);
        adw_preferences_group_add (group, tones_row);
    }

    if (cc_turtle_settings_has_key (self->turtle_settings, "dim-style"))
        adw_preferences_group_add (group,
                                   make_hub_row ("weather-clear-night-symbolic",
                                                 _("Background Window _Dimming"),
                                                 _("Darkness, tint, and blur for dimmed windows"),
                                                 G_CALLBACK (push_dimming_subpage), self));

    if (cc_turtle_settings_has_key (self->tint_settings, "seam-tone"))
        adw_preferences_group_add (group,
                                   make_hub_row ("view-dual-symbolic",
                                                 _("Workspace _Seam"),
                                                 _("Divider bar color between workspaces"),
                                                 G_CALLBACK (push_seam_subpage), self));

    if (self->tint_settings != NULL)
        adw_preferences_group_add (group,
                                   make_hub_row ("applications-system-symbolic",
                                                 _("_App Styling"),
                                                 _("GTK 4 stylesheet override and Flatpak apps"),
                                                 G_CALLBACK (push_compat_subpage), self));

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

    g_clear_object (&self->interface_settings);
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
cc_turtle_appearance_attach (CcPanel             *panel,
                             AdwPreferencesPage  *page,
                             AdwPreferencesGroup *color_group,
                             AdwPreferencesGroup *appearance_group)
{
    CcTurtleAppearance *self;
    AdwPreferencesGroup *group;
    GtkWidget *row;

    self = g_object_new (CC_TYPE_TURTLE_APPEARANCE, NULL);
    self->panel = panel;
    self->interface_settings = g_settings_new (INTERFACE_SCHEMA);
    self->turtle_settings = cc_turtle_settings_new_if_installed (TURTLE_SCHEMA);
    self->blur_settings = cc_turtle_settings_new_if_installed (TURTLE_BLUR_SCHEMA);
    self->tint_settings = cc_turtle_settings_new_if_installed (TURTLE_TINT_SCHEMA);

    if (!cc_turtle_settings_has_key (self->turtle_settings, "transparent-ui") &&
        self->blur_settings == NULL && self->tint_settings == NULL) {
        g_object_unref (self);
        return NULL;
    }

    ensure_appearance_css ();

    /* 1. Unified Color group (replaces stock Accent Color when tint schema
     * is installed). */
    if (self->tint_settings != NULL) {
        AdwPreferencesGroup *c_group;
        GtkWidget *swatch_row;
        GtkWidget *hue_scale;
        GtkWidget *mode_grid;
        GtkWidget *intensity_scale;
        gboolean has_apps_key = cc_turtle_settings_has_key (self->tint_settings, "apps");

        if (color_group != NULL) {
            c_group = color_group;
            gtk_widget_set_visible (GTK_WIDGET (c_group), TRUE);
        } else {
            c_group = cc_turtle_group_new (page, _("Color"), NULL);
        }

        /* Single horizontal row of swatches: Wallpaper | GNOME | Custom. */
        swatch_row = adw_preferences_row_new ();
        gtk_list_box_row_set_activatable (GTK_LIST_BOX_ROW (swatch_row), FALSE);
        gtk_widget_set_focusable (swatch_row, FALSE);
        gtk_accessible_update_property (GTK_ACCESSIBLE (swatch_row),
                                        GTK_ACCESSIBLE_PROPERTY_LABEL, _("Color"), -1);

        self->swatch_wrap = adw_wrap_box_new ();
        adw_wrap_box_set_align (ADW_WRAP_BOX (self->swatch_wrap), 0.5f);
        adw_wrap_box_set_child_spacing (ADW_WRAP_BOX (self->swatch_wrap), 4);
        adw_wrap_box_set_line_spacing (ADW_WRAP_BOX (self->swatch_wrap), 8);
        gtk_widget_set_halign (self->swatch_wrap, GTK_ALIGN_CENTER);
        gtk_widget_set_margin_top (self->swatch_wrap, 10);
        gtk_widget_set_margin_bottom (self->swatch_wrap, 10);
        gtk_widget_set_margin_start (self->swatch_wrap, 10);
        gtk_widget_set_margin_end (self->swatch_wrap, 10);
        gtk_list_box_row_set_child (GTK_LIST_BOX_ROW (swatch_row), self->swatch_wrap);
        adw_preferences_group_add (c_group, swatch_row);

        /* Conditional Custom Hue row, visible when Custom swatch is selected. */
        self->hue_row = adw_action_row_new ();
        adw_preferences_row_set_title (ADW_PREFERENCES_ROW (self->hue_row), _("Custom Hue"));
        self->hue_adjustment = gtk_adjustment_new (260, 0, 360, 1, 15, 0);
        hue_scale = gtk_scale_new (GTK_ORIENTATION_HORIZONTAL, self->hue_adjustment);
        gtk_scale_set_draw_value (GTK_SCALE (hue_scale), FALSE);
        gtk_range_set_round_digits (GTK_RANGE (hue_scale), 0);
        cc_turtle_scale_ignore_scroll (hue_scale);
        gtk_widget_set_size_request (hue_scale, 240, -1);
        gtk_widget_set_valign (hue_scale, GTK_ALIGN_CENTER);
        gtk_widget_add_css_class (hue_scale, "turtle-hue-scale");
        gtk_accessible_update_property (GTK_ACCESSIBLE (hue_scale), GTK_ACCESSIBLE_PROPERTY_LABEL,
                                        _("Custom Hue"), -1);
        g_signal_connect_object (self->hue_adjustment, "value-changed",
                                 G_CALLBACK (on_hue_changed), self, G_CONNECT_SWAPPED);
        adw_action_row_add_suffix (ADW_ACTION_ROW (self->hue_row), hue_scale);
        adw_action_row_set_activatable_widget (ADW_ACTION_ROW (self->hue_row), hue_scale);
        adw_preferences_group_add (c_group, self->hue_row);

        /* 3-step illustrated color mode: Accent Only | Shell | Shell & Apps. */
        self->mode_row = g_object_new (CC_TYPE_CONTENT_ROW, NULL);
        adw_preferences_row_set_title (ADW_PREFERENCES_ROW (self->mode_row), _("Apply Color To"));

        mode_grid = gtk_grid_new ();
        gtk_grid_set_column_homogeneous (GTK_GRID (mode_grid), TRUE);
        gtk_grid_set_column_spacing (GTK_GRID (mode_grid), 14);
        gtk_grid_set_row_spacing (GTK_GRID (mode_grid), 6);
        gtk_widget_set_hexpand (mode_grid, TRUE);
        gtk_widget_set_margin_top (mode_grid, 4);
        gtk_widget_set_margin_bottom (mode_grid, 8);
        gtk_widget_set_margin_start (mode_grid, 4);
        gtk_widget_set_margin_end (mode_grid, 4);

        for (int i = 0; i < N_COLOR_MODES; i++) {
            GtkWidget *toggle;
            GtkWidget *area;
            GtkWidget *label;
            ModePreviewData *preview_data;

            if (i == COLOR_MODE_SHELL_AND_APPS && !has_apps_key)
                continue;

            preview_data = g_new0 (ModePreviewData, 1);
            preview_data->mode = (ColorMode) i;

            area = gtk_drawing_area_new ();
            gtk_widget_set_hexpand (area, TRUE);
            gtk_widget_set_size_request (area, -1, 100);
            g_object_set_data (G_OBJECT (area), "turtle-mode-preview", preview_data);
            gtk_drawing_area_set_draw_func (GTK_DRAWING_AREA (area),
                                            draw_color_mode_preview, preview_data, g_free);

            toggle = gtk_toggle_button_new ();
            gtk_button_set_child (GTK_BUTTON (toggle), area);
            gtk_widget_add_css_class (toggle, "background-preview-button");
            if (i > 0 && self->mode_buttons[0] != NULL)
                gtk_toggle_button_set_group (GTK_TOGGLE_BUTTON (toggle),
                                             GTK_TOGGLE_BUTTON (self->mode_buttons[0]));
            g_object_set_data (G_OBJECT (toggle), "color-mode", GINT_TO_POINTER (i));
            g_signal_connect (toggle, "toggled", G_CALLBACK (on_color_mode_toggled), self);

            label = gtk_label_new_with_mnemonic (_(COLOR_MODE_LABELS[i]));
            gtk_label_set_mnemonic_widget (GTK_LABEL (label), toggle);
            gtk_accessible_update_relation (GTK_ACCESSIBLE (toggle),
                                            GTK_ACCESSIBLE_RELATION_LABELLED_BY, label, NULL, -1);
            gtk_accessible_update_property (GTK_ACCESSIBLE (toggle),
                                            GTK_ACCESSIBLE_PROPERTY_LABEL,
                                            _(COLOR_MODE_A11Y_LABELS[i]), -1);

            gtk_grid_attach (GTK_GRID (mode_grid), toggle, i, 0, 1, 1);
            gtk_grid_attach (GTK_GRID (mode_grid), label, i, 1, 1, 1);

            self->mode_buttons[i] = toggle;
            self->mode_areas[i] = area;
        }

        cc_content_row_add_content (CC_CONTENT_ROW (self->mode_row), mode_grid);
        adw_preferences_group_add (c_group, self->mode_row);

        /* Intensity slider: visible whenever surfaces are tinted (Shell or Shell & Apps). */
        self->tint_intensity_row = adw_action_row_new ();
        adw_preferences_row_set_title (ADW_PREFERENCES_ROW (self->tint_intensity_row), _("Intensity"));
        self->tint_intensity_adjustment = gtk_adjustment_new (1, 0, G_N_ELEMENTS (TINT_INTENSITIES) - 1, 1, 1, 0);
        intensity_scale = gtk_scale_new (GTK_ORIENTATION_HORIZONTAL, self->tint_intensity_adjustment);
        gtk_scale_set_draw_value (GTK_SCALE (intensity_scale), FALSE);
        gtk_scale_set_has_origin (GTK_SCALE (intensity_scale), TRUE);
        gtk_scale_set_digits (GTK_SCALE (intensity_scale), 0);
        gtk_range_set_round_digits (GTK_RANGE (intensity_scale), 0);
        cc_turtle_scale_ignore_scroll (intensity_scale);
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
        adw_preferences_group_add (c_group, self->tint_intensity_row);

        /* Compact Flatpak prompt shown only when Shell & Apps is selected and
         * Flatpak GTK 4 access isn't enabled yet; hides once enabled and shows
         * a restart notice dialog. */
        if (has_apps_key) {
            GtkWidget *enable_btn;

            self->tint_flatpak_prompt_row = adw_action_row_new ();
            adw_preferences_row_set_title (ADW_PREFERENCES_ROW (self->tint_flatpak_prompt_row),
                                           _("Flatpak Apps"));
            adw_action_row_set_subtitle (ADW_ACTION_ROW (self->tint_flatpak_prompt_row),
                                         _("Apply colors to Flatpak apps as well"));
            enable_btn = gtk_button_new_with_mnemonic (_("_Enable"));
            gtk_widget_set_valign (enable_btn, GTK_ALIGN_CENTER);
            g_signal_connect_object (enable_btn, "clicked",
                                     G_CALLBACK (on_enable_flatpak_prompt_clicked), self,
                                     G_CONNECT_SWAPPED);
            adw_action_row_add_suffix (ADW_ACTION_ROW (self->tint_flatpak_prompt_row), enable_btn);
            adw_action_row_set_activatable_widget (ADW_ACTION_ROW (self->tint_flatpak_prompt_row), enable_btn);
            adw_preferences_group_add (c_group, self->tint_flatpak_prompt_row);
        }

        sync_tint_intensity (self);
        sync_hue (self);
        rebuild_swatches (self);
        sync_color_visibility (self);
        sync_mode_previews (self);

        g_signal_connect_object (self->tint_settings, "changed",
                                 G_CALLBACK (on_tint_setting_changed), self, 0);
        g_signal_connect_object (self->interface_settings, "changed::accent-color",
                                 G_CALLBACK (on_interface_accent_changed), self,
                                 G_CONNECT_SWAPPED);
        g_signal_connect_object (self->interface_settings, "changed::color-scheme",
                                 G_CALLBACK (on_style_dark_changed), self,
                                 G_CONNECT_SWAPPED);
        g_signal_connect_object (adw_style_manager_get_default (), "notify::dark",
                                 G_CALLBACK (on_style_dark_changed), self,
                                 G_CONNECT_SWAPPED);
    }

    /* 2. Shell Appearance: Transparency & Blur + Animations + Advanced. */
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

    /* GNOME's own switch, which apps follow too. Unlike Accessibility's
     * Reduced Motion it leaves no fades either, for slower computers. */
    adw_preferences_group_add (group,
                               cc_turtle_switch_row_new (self->interface_settings, "enable-animations",
                                                         _("A_nimations"),
                                                         _("Animate transitions on the desktop and in supported apps")));

    row = cc_turtle_nav_row_new (_("Ad_vanced"),
                                 _("Blur, surface tones, app compatibility, dimming, and seam"),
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
    sync_color_visibility (self);
}
