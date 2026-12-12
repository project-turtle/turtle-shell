/* cc-turtle-pip-page.h
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include <adwaita.h>

G_BEGIN_DECLS

/* Adds the Picture-in-Picture groups (org.gnome.shell.turtle.pip) to `page`;
 * FALSE (nothing added) when the running shell doesn't have that schema. */
gboolean cc_turtle_pip_add_groups (AdwPreferencesPage *page);

G_END_DECLS
