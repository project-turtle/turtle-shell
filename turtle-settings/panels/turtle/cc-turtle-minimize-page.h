/* cc-turtle-minimize-page.h
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include <adwaita.h>
#include <shell/cc-panel.h>

G_BEGIN_DECLS

/* Whether the running shell has org.gnome.shell.turtle.minimize-animation. */
gboolean cc_turtle_minimize_schema_exists (void);

/* Opens Minimize's Advanced subpage (duration, genie shape). */
void cc_turtle_minimize_push_page (CcPanel *panel);

G_END_DECLS
