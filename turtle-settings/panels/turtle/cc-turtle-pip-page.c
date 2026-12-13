/* cc-turtle-pip-page.c
 *
 * Picture-in-Picture's Advanced subpage on the Window Management page
 * (org.gnome.shell.turtle.pip, js/ui/turtle/pip.js in Turtle Shell): the
 * window titles, plus development settings for trying out how large a PiP
 * is in the overview. The main switches are in
 * cc-turtle-windows-panel.blp. Every row applies live.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-pip-page.h"

#include <glib/gi18n.h>

#define PIP_SCHEMA "org.gnome.shell.turtle.pip"

/* ---- rows ---------------------------------------------------------------- */

static char *
format_percent (GtkScale *scale, double value, gpointer data)
{
    return g_strdup_printf ("%.0f%%", value * 100);
}

/* A 0..1 setting as a slider row showing a percentage (also used by the
 * Window Management page's dimming subpage). */
GtkWidget *
cc_turtle_add_percent_scale (GSettings *settings, AdwPreferencesGroup *group, const char *key,
                             const char *title, const char *subtitle,
                             double lower, double upper, double step)
{
    GtkWidget *row = adw_action_row_new ();
    GtkAdjustment *adjustment = gtk_adjustment_new (lower, lower, upper, step, step * 10, 0);
    GtkWidget *scale = gtk_scale_new (GTK_ORIENTATION_HORIZONTAL, adjustment);

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    if (subtitle != NULL)
        adw_action_row_set_subtitle (ADW_ACTION_ROW (row), subtitle);
    gtk_scale_set_digits (GTK_SCALE (scale), 2);
    gtk_scale_set_draw_value (GTK_SCALE (scale), TRUE);
    gtk_scale_set_value_pos (GTK_SCALE (scale), GTK_POS_LEFT);
    gtk_scale_set_format_value_func (GTK_SCALE (scale), format_percent, NULL, NULL);
    gtk_range_set_round_digits (GTK_RANGE (scale), 2);
    gtk_widget_set_size_request (scale, 220, -1);
    gtk_widget_set_valign (scale, GTK_ALIGN_CENTER);
    adw_action_row_add_suffix (ADW_ACTION_ROW (row), scale);

    g_settings_bind (settings, key, adjustment, "value", G_SETTINGS_BIND_DEFAULT);
    adw_preferences_group_add (group, row);
    return row;
}

/* Window titles: one comma-separated line, applied with the row's button. */
static void
sync_titles (AdwEntryRow *row)
{
    GSettings *settings = g_object_get_data (G_OBJECT (row), "pip-settings");
    g_auto(GStrv) titles = g_settings_get_strv (settings, "titles");
    g_autofree char *text = g_strjoinv (", ", titles);

    gtk_editable_set_text (GTK_EDITABLE (row), text);
}

static void
on_titles_apply (AdwEntryRow *row)
{
    GSettings *settings = g_object_get_data (G_OBJECT (row), "pip-settings");
    g_auto(GStrv) parts = g_strsplit (gtk_editable_get_text (GTK_EDITABLE (row)), ",", -1);
    g_autoptr(GStrvBuilder) builder = g_strv_builder_new ();
    g_auto(GStrv) titles = NULL;

    for (guint i = 0; parts[i] != NULL; i++) {
        g_strstrip (parts[i]);
        if (parts[i][0] != '\0')
            g_strv_builder_add (builder, parts[i]);
    }
    titles = g_strv_builder_end (builder);
    g_settings_set_strv (settings, "titles", (const char * const *) titles);
}

static void
on_titles_setting_changed (GSettings *settings, const char *key, AdwEntryRow *row)
{
    sync_titles (row);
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
cc_turtle_pip_schema_exists (void)
{
    GSettingsSchemaSource *source = g_settings_schema_source_get_default ();
    g_autoptr(GSettingsSchema) schema = NULL;

    if (source != NULL)
        schema = g_settings_schema_source_lookup (source, PIP_SCHEMA, TRUE);
    return schema != NULL;
}

void
cc_turtle_pip_push_advanced_page (CcPanel *panel)
{
    g_autoptr(GSettings) settings = NULL;
    AdwToolbarView *toolbar;
    AdwPreferencesPage *page;
    AdwNavigationPage *nav_page;
    AdwPreferencesGroup *group;
    GtkWidget *titles;

    if (!cc_turtle_pip_schema_exists ())
        return;

    settings = g_settings_new (PIP_SCHEMA);
    toolbar = ADW_TOOLBAR_VIEW (adw_toolbar_view_new ());
    page = ADW_PREFERENCES_PAGE (adw_preferences_page_new ());
    adw_toolbar_view_add_top_bar (toolbar, adw_header_bar_new ());
    adw_toolbar_view_set_content (toolbar, GTK_WIDGET (page));
    nav_page = adw_navigation_page_new (GTK_WIDGET (toolbar), _("Picture-in-Picture"));

    group = new_group (page, NULL,
                       _("Picture-in-picture windows from Firefox and Chrome are recognized by their titles."));
    titles = adw_entry_row_new ();
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (titles), _("Window Titles (comma separated)"));
    adw_entry_row_set_show_apply_button (ADW_ENTRY_ROW (titles), TRUE);
    g_object_set_data_full (G_OBJECT (titles), "pip-settings", g_object_ref (settings), g_object_unref);
    sync_titles (ADW_ENTRY_ROW (titles));
    g_signal_connect (titles, "apply", G_CALLBACK (on_titles_apply), NULL);
    g_signal_connect_object (settings, "changed::titles", G_CALLBACK (on_titles_setting_changed), titles, 0);
    adw_preferences_group_add (group, titles);

    group = new_group (page, _("Development"),
                       _("For trying out what feels right; these may change or go away."));
    cc_turtle_add_percent_scale (settings, group, "overview-scale", _("Size in the Overview"),
               _("How large picture-in-picture windows are in the overview's corner, compared to on the desktop"),
               0.1, 1.0, 0.05);
    cc_turtle_add_percent_scale (settings, group, "overview-max-size", _("Largest Size in the Overview"),
               _("How much of the screen's width and height they may take in the overview's corner"),
               0.05, 1.0, 0.01);

    cc_panel_push_subpage (panel, nav_page);
}
