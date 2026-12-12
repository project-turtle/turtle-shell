/* cc-turtle-pip-page.h
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include <adwaita.h>
#include <shell/cc-panel.h>

G_BEGIN_DECLS

/* A preferences group with one row that opens the Picture-in-Picture
 * development settings (org.gnome.shell.turtle.pip), or NULL when the
 * running shell doesn't have that schema. */
AdwPreferencesGroup *cc_turtle_pip_group_new (CcPanel *panel);

G_END_DECLS
