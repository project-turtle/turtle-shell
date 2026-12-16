/* cc-turtle-pip-page.c
 *
 * Picture-in-Picture's Advanced subpage on the Windows page
 * (org.gnome.shell.turtle.pip, js/ui/turtle/pip.js in Turtle Shell): the
 * window titles it recognizes, and how large picture-in-picture windows are
 * in the overview. The main switches are in cc-turtle-windows-panel.blp.
 * Every row applies live.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-pip-page.h"
#include "cc-turtle-rows.h"

#include <glib/gi18n.h>

#define PIP_SCHEMA "org.gnome.shell.turtle.pip"

static const char *const TITLE_KEYS[] = { "titles", NULL };
static const char *const OVERVIEW_KEYS[] = { "overview-scale", "overview-max-size", NULL };

/* A 0..1 setting as a slider row showing a percentage. */
GtkWidget *
cc_turtle_add_percent_scale (GSettings *settings, AdwPreferencesGroup *group, const char *key,
                             const char *title, const char *subtitle,
                             double lower, double upper, double step)
{
    GtkWidget *row = cc_turtle_scale_row_new (settings, key, title, subtitle,
                                              lower, upper, step, CC_TURTLE_UNIT_PERCENT);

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

gboolean
cc_turtle_pip_schema_exists (void)
{
    g_autoptr(GSettings) settings = cc_turtle_settings_new_if_installed (PIP_SCHEMA);

    return settings != NULL;
}

void
cc_turtle_pip_push_advanced_page (CcPanel *panel)
{
    g_autoptr(GSettings) settings = cc_turtle_settings_new_if_installed (PIP_SCHEMA);
    AdwPreferencesPage *page;
    AdwNavigationPage *nav_page;
    AdwPreferencesGroup *group;
    GtkWidget *titles;

    if (settings == NULL)
        return;

    nav_page = cc_turtle_subpage_new (_("Picture-in-Picture"), &page);

    group = cc_turtle_group_new (page, _("Window Titles"),
                                 _("Picture-in-picture windows from Firefox and Chrome are recognized "
                                   "by their titles. Separate titles with commas."));
    cc_turtle_group_add_restore_defaults (group, settings, TITLE_KEYS);
    titles = adw_entry_row_new ();
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (titles), _("Window Titles"));
    adw_entry_row_set_show_apply_button (ADW_ENTRY_ROW (titles), TRUE);
    g_object_set_data_full (G_OBJECT (titles), "pip-settings", g_object_ref (settings), g_object_unref);
    sync_titles (ADW_ENTRY_ROW (titles));
    g_signal_connect (titles, "apply", G_CALLBACK (on_titles_apply), NULL);
    g_signal_connect_object (settings, "changed::titles", G_CALLBACK (on_titles_setting_changed), titles, 0);
    adw_preferences_group_add (group, titles);

    group = cc_turtle_group_new (page, _("Overview"),
                                 _("How large picture-in-picture windows are in the overview's corner"));
    cc_turtle_group_add_restore_defaults (group, settings, OVERVIEW_KEYS);
    cc_turtle_add_percent_scale (settings, group, "overview-scale", _("Overview Scale"),
                                 _("Their size compared to on the desktop"),
                                 0.1, 1.0, 0.05);
    cc_turtle_add_percent_scale (settings, group, "overview-max-size", _("Maximum Size"),
                                 _("The most of the screen's width and height they may take"),
                                 0.05, 1.0, 0.01);

    cc_panel_push_subpage (panel, nav_page);
}
