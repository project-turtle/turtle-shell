/* cc-turtle-button-layout.h
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include <adwaita.h>

G_BEGIN_DECLS

#define CC_TYPE_TURTLE_BUTTON_LAYOUT (cc_turtle_button_layout_get_type ())
G_DECLARE_FINAL_TYPE (CcTurtleButtonLayout, cc_turtle_button_layout, CC, TURTLE_BUTTON_LAYOUT, AdwBin)

/* An editor for `key` (a button-layout string such as
 * "appmenu:minimize,maximize,close") of `settings`. */
GtkWidget *cc_turtle_button_layout_new (GSettings  *settings,
                                        const char *key);

G_END_DECLS
