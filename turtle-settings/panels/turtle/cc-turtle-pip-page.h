/* cc-turtle-pip-page.h
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include <adwaita.h>

G_BEGIN_DECLS

/* Whether the running shell has org.gnome.shell.turtle.pip. */
gboolean cc_turtle_pip_schema_exists (void);

/* Adds Overview and Window Titles groups to the Picture-in-Picture subpage
 * (hidden while Picture-in-Picture is off). */
void cc_turtle_pip_populate_page (AdwPreferencesPage *page);

/* Adds a slider row for a 0..1 setting, showing a percentage. */
GtkWidget *cc_turtle_add_percent_scale (GSettings *settings, AdwPreferencesGroup *group,
                                        const char *key, const char *title, const char *subtitle,
                                        double lower, double upper, double step);

G_END_DECLS
