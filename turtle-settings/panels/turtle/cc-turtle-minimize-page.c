/* cc-turtle-minimize-page.c
 *
 * Minimize's Advanced subpage on the Windows page
 * (org.gnome.shell.turtle.minimize-animation, js/ui/turtle/genie.js in
 * Turtle Shell): the duration, how far back a restored window must be before
 * it takes clicks (js/ui/turtle/windowInert.js; hidden for a shell without
 * the key), and the genie's curve shape (hidden while Scale is picked).
 * Genie / Scale itself is on the Windows page. Every row applies to the
 * next minimize.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-minimize-page.h"
#include "cc-turtle-rows.h"

#include <glib/gi18n.h>

#define MINIMIZE_SCHEMA "org.gnome.shell.turtle.minimize-animation"

static const char *const TIMING_KEYS[] = { "duration", NULL };
static const char *const INPUT_KEYS[] = { "unminimize-input-at", NULL };
static const char *const SHAPE_KEYS[] = { "lead", "squeeze", "stretch", "taper", "fade-start", NULL };

/* The genie's shape only matters while it is picked. */
static void
sync_genie_rows (GSettings *settings, const char *key, GtkWidget *group)
{
    g_autofree char *effect = g_settings_get_string (settings, "effect");

    gtk_widget_set_visible (group, g_strcmp0 (effect, "genie") == 0);
}

gboolean
cc_turtle_minimize_schema_exists (void)
{
    g_autoptr(GSettings) settings = cc_turtle_settings_new_if_installed (MINIMIZE_SCHEMA);

    return settings != NULL;
}

void
cc_turtle_minimize_push_page (CcPanel *panel)
{
    g_autoptr(GSettings) settings = cc_turtle_settings_new_if_installed (MINIMIZE_SCHEMA);
    AdwNavigationPage *nav_page;
    AdwPreferencesPage *page;
    AdwPreferencesGroup *group;
    AdwPreferencesGroup *shape;
    AdwPreferencesGroup *input;

    if (settings == NULL)
        return;

    nav_page = cc_turtle_subpage_new (_("Minimize"), &page);

    group = cc_turtle_group_new (page, _("Timing"), NULL);
    cc_turtle_group_add_restore_defaults (group, settings, TIMING_KEYS);
    adw_preferences_group_add (group,
                               cc_turtle_scale_row_new (settings, "duration", _("_Duration"),
                                                        _("How long minimizing and restoring take"),
                                                        100, 2000, 50, CC_TURTLE_UNIT_MS));

    if (cc_turtle_settings_has_key (settings, "unminimize-input-at")) {
        input = cc_turtle_group_new (page, _("Clicks"),
                                     _("Windows ignore clicks while they minimize and until they are mostly restored"));
        cc_turtle_group_add_restore_defaults (input, settings, INPUT_KEYS);
        adw_preferences_group_add (input,
                                   cc_turtle_scale_row_new (settings, "unminimize-input-at", _("Clickable From"),
                                                            _("How much of its way back a restored window must cover"),
                                                            0.0, 1.0, 0.01, CC_TURTLE_UNIT_PERCENT));
    }

    shape = cc_turtle_group_new (page, _("Genie Shape"),
                                 _("How the window bends on its way into the dock"));
    cc_turtle_group_add_restore_defaults (shape, settings, SHAPE_KEYS);
    adw_preferences_group_add (shape,
                               cc_turtle_scale_row_new (settings, "lead", _("Head Start"),
                                                        _("How far ahead the edge facing the dock starts"),
                                                        0.0, 0.6, 0.01, CC_TURTLE_UNIT_PERCENT));
    adw_preferences_group_add (shape,
                               cc_turtle_scale_row_new (settings, "squeeze", _("Narrowing First"),
                                                        _("How far narrowing runs ahead of sliding down"),
                                                        0.0, 0.8, 0.01, CC_TURTLE_UNIT_PERCENT));
    adw_preferences_group_add (shape,
                               cc_turtle_scale_row_new (settings, "stretch", _("Stretch"),
                                                        _("How far the far edge is held back"),
                                                        0.0, 0.3, 0.01, CC_TURTLE_UNIT_PERCENT));
    adw_preferences_group_add (shape,
                               cc_turtle_scale_row_new (settings, "taper", _("Taper"),
                                                        _("How much narrower the edge facing the dock gets"),
                                                        0.0, 0.95, 0.01, CC_TURTLE_UNIT_PERCENT));
    adw_preferences_group_add (shape,
                               cc_turtle_scale_row_new (settings, "fade-start", _("Fade Start"),
                                                        _("When the window starts fading out"),
                                                        0.0, 1.0, 0.01, CC_TURTLE_UNIT_PERCENT));
    g_signal_connect_object (settings, "changed::effect", G_CALLBACK (sync_genie_rows), shape, 0);
    sync_genie_rows (settings, "effect", GTK_WIDGET (shape));

    /* The rows hold their own references (g_settings_bind); the signal
     * handler needs it alive as long as the page. */
    g_object_set_data_full (G_OBJECT (nav_page), "minimize-settings",
                            g_object_ref (settings), g_object_unref);

    cc_panel_push_subpage (panel, nav_page);
}
