/* cc-turtle-minimize-page.c
 *
 * Minimize Animation, a development subpage of the Window Management page
 * (org.gnome.shell.turtle.minimize-animation, js/ui/turtle/genie.js in
 * Turtle Shell): genie or stock, its duration (in steps of 50 ms) and the
 * genie's shape. Every row applies to the next minimize.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-minimize-page.h"
#include "cc-turtle-pip-page.h"

#include <glib/gi18n.h>

#define MINIMIZE_SCHEMA "org.gnome.shell.turtle.minimize-animation"

/* ---- rows ---------------------------------------------------------------- */

static char *
format_ms (GtkScale *scale, double value, gpointer data)
{
    return g_strdup_printf ("%.0f ms", value);
}

/* Dragging or clicking the scale lands on a multiple of its step. */
static gboolean
on_snapped_change_value (GtkRange *range, GtkScrollType scroll, double value, gpointer data)
{
    GtkAdjustment *adjustment = gtk_range_get_adjustment (range);
    double step = gtk_adjustment_get_step_increment (adjustment);

    /* Rounded to the nearest step (the values here are never negative). */
    value = CLAMP ((double) (gint64) (value / step + 0.5) * step,
                   gtk_adjustment_get_lower (adjustment),
                   gtk_adjustment_get_upper (adjustment));
    gtk_range_set_value (range, value);
    return TRUE;
}

static GtkWidget *
add_scale (GSettings *settings, AdwPreferencesGroup *group, const char *key,
           const char *title, const char *subtitle,
           double lower, double upper, double step, int digits, gboolean snap,
           GtkScaleFormatValueFunc format)
{
    GtkWidget *row = adw_action_row_new ();
    GtkAdjustment *adjustment = gtk_adjustment_new (lower, lower, upper, step, step * 10, 0);
    GtkWidget *scale = gtk_scale_new (GTK_ORIENTATION_HORIZONTAL, adjustment);

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    adw_action_row_set_subtitle (ADW_ACTION_ROW (row), subtitle);
    gtk_scale_set_digits (GTK_SCALE (scale), digits);
    gtk_scale_set_draw_value (GTK_SCALE (scale), TRUE);
    gtk_scale_set_value_pos (GTK_SCALE (scale), GTK_POS_LEFT);
    gtk_scale_set_format_value_func (GTK_SCALE (scale), format, NULL, NULL);
    gtk_range_set_round_digits (GTK_RANGE (scale), digits);
    if (snap)
        g_signal_connect (scale, "change-value", G_CALLBACK (on_snapped_change_value), NULL);
    gtk_widget_set_size_request (scale, 220, -1);
    gtk_widget_set_valign (scale, GTK_ALIGN_CENTER);
    adw_action_row_add_suffix (ADW_ACTION_ROW (row), scale);

    g_settings_bind (settings, key, adjustment, "value", G_SETTINGS_BIND_DEFAULT);
    adw_preferences_group_add (group, row);
    return row;
}

/* effect: 'genie' <-> the switch on. */
static gboolean
effect_get_mapping (GValue *value, GVariant *variant, gpointer data)
{
    g_value_set_boolean (value, g_strcmp0 (g_variant_get_string (variant, NULL), "genie") == 0);
    return TRUE;
}

static GVariant *
effect_set_mapping (const GValue *value, const GVariantType *type, gpointer data)
{
    return g_variant_new_string (g_value_get_boolean (value) ? "genie" : "scale");
}

/* The genie's own rows only matter while it is on. */
static void
sync_genie_rows (GSettings *settings, const char *key, GtkWidget *group)
{
    g_autofree char *effect = g_settings_get_string (settings, "effect");

    gtk_widget_set_sensitive (group, g_strcmp0 (effect, "genie") == 0);
}

static void
on_reset_clicked (GtkButton *button, GSettings *settings)
{
    g_autoptr(GSettingsSchema) schema = NULL;
    g_auto(GStrv) keys = NULL;

    g_object_get (settings, "settings-schema", &schema, NULL);
    keys = g_settings_schema_list_keys (schema);
    for (guint i = 0; keys[i] != NULL; i++)
        g_settings_reset (settings, keys[i]);
}

/* ---- page ---------------------------------------------------------------- */

static AdwPreferencesGroup *
new_group (AdwPreferencesPage *page, const char *title, const char *description)
{
    AdwPreferencesGroup *group = ADW_PREFERENCES_GROUP (adw_preferences_group_new ());

    if (title != NULL)
        adw_preferences_group_set_title (group, title);
    if (description != NULL)
        adw_preferences_group_set_description (group, description);
    adw_preferences_page_add (page, group);
    return group;
}

gboolean
cc_turtle_minimize_schema_exists (void)
{
    GSettingsSchemaSource *source = g_settings_schema_source_get_default ();
    g_autoptr(GSettingsSchema) schema = NULL;

    if (source != NULL)
        schema = g_settings_schema_source_lookup (source, MINIMIZE_SCHEMA, TRUE);
    return schema != NULL;
}

void
cc_turtle_minimize_push_page (CcPanel *panel)
{
    g_autoptr(GSettings) settings = NULL;
    AdwToolbarView *toolbar;
    AdwPreferencesPage *page;
    AdwPreferencesGroup *group;
    AdwPreferencesGroup *shape;
    GtkWidget *row;
    GtkWidget *reset;

    if (!cc_turtle_minimize_schema_exists ())
        return;

    settings = g_settings_new (MINIMIZE_SCHEMA);
    toolbar = ADW_TOOLBAR_VIEW (adw_toolbar_view_new ());
    page = ADW_PREFERENCES_PAGE (adw_preferences_page_new ());
    adw_toolbar_view_add_top_bar (toolbar, adw_header_bar_new ());
    adw_toolbar_view_set_content (toolbar, GTK_WIDGET (page));
    adw_preferences_page_set_description (page,
        _("Development settings for how windows minimize into their dock icon. "
          "For trying out what feels right; these may change or go away."));

    group = new_group (page, NULL, NULL);
    row = adw_switch_row_new ();
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), _("Genie Effect"));
    adw_action_row_set_subtitle (ADW_ACTION_ROW (row),
                                 _("Off: windows shrink evenly into the icon"));
    g_settings_bind_with_mapping (settings, "effect", row, "active", G_SETTINGS_BIND_DEFAULT,
                                  effect_get_mapping, effect_set_mapping, NULL, NULL);
    adw_preferences_group_add (group, row);

    group = new_group (page, _("Timing"), NULL);
    add_scale (settings, group, "duration", _("Duration"),
               _("How long minimizing and unminimizing take"),
               100, 2000, 50, 0, TRUE, format_ms);

    shape = new_group (page, _("Shape"), NULL);
    cc_turtle_add_percent_scale (settings, shape, "lead", _("Head Start"),
                                 _("How far ahead the edge facing the dock starts"),
                                 0.0, 0.6, 0.01);
    cc_turtle_add_percent_scale (settings, shape, "squeeze", _("Narrowing First"),
                                 _("How far narrowing runs ahead of sliding down"),
                                 0.0, 0.8, 0.01);
    cc_turtle_add_percent_scale (settings, shape, "stretch", _("Stretch"),
                                 _("How far the far edge is held back, stretching the window"),
                                 0.0, 0.3, 0.01);
    cc_turtle_add_percent_scale (settings, shape, "taper", _("Taper"),
                                 _("How much narrower the edge facing the dock may get"),
                                 0.0, 0.95, 0.01);
    cc_turtle_add_percent_scale (settings, shape, "fade-start", _("Fade Start"),
                                 _("When the window starts fading out"),
                                 0.0, 1.0, 0.01);
    g_signal_connect_object (settings, "changed::effect", G_CALLBACK (sync_genie_rows), shape, 0);
    sync_genie_rows (settings, "effect", GTK_WIDGET (shape));

    group = new_group (page, NULL, NULL);
    reset = gtk_button_new_with_mnemonic (_("_Reset to Defaults"));
    gtk_widget_set_halign (reset, GTK_ALIGN_CENTER);
    gtk_widget_add_css_class (reset, "pill");
    g_signal_connect_object (reset, "clicked", G_CALLBACK (on_reset_clicked), settings, 0);
    adw_preferences_group_add (group, reset);

    /* The rows hold their own references (g_settings_bind); the signal
     * handlers need it alive as long as the page. */
    g_object_set_data_full (G_OBJECT (toolbar), "minimize-settings",
                            g_object_ref (settings), g_object_unref);

    cc_panel_push_subpage (panel, adw_navigation_page_new (GTK_WIDGET (toolbar),
                                                           _("Minimize Animation")));
}
