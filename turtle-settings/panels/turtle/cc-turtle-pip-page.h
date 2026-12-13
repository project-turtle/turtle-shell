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

/* Opens Picture-in-Picture's Advanced subpage (window titles, development). */
void cc_turtle_pip_push_advanced_page (CcPanel *panel);

G_END_DECLS
