/* cc-turtle-minimize-page.h
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include <adwaita.h>

G_BEGIN_DECLS

/* Whether the running shell has org.gnome.shell.turtle.minimize-animation. */
gboolean cc_turtle_minimize_schema_exists (void);

/* Adds Timing and Genie Shape tuning groups to the Minimize subpage. */
void cc_turtle_minimize_populate_page (AdwPreferencesPage *page);

G_END_DECLS
