/* cc-turtle-pip-page.h
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include <adwaita.h>
#include <shell/cc-panel.h>

G_BEGIN_DECLS

/* Whether the running shell has org.gnome.shell.turtle.pip. */
gboolean cc_turtle_pip_schema_exists (void);

/* Opens Picture-in-Picture's Advanced subpage (window titles, overview size). */
void cc_turtle_pip_push_advanced_page (CcPanel *panel);

/* Adds a slider row for a 0..1 setting, showing a percentage. */
GtkWidget *cc_turtle_add_percent_scale (GSettings *settings, AdwPreferencesGroup *group,
                                        const char *key, const char *title, const char *subtitle,
                                        double lower, double upper, double step);

G_END_DECLS
