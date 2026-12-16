/* cc-turtle-appearance.h
 *
 * Turtle Shell appearance controls (Transparency & Blur, Dynamic Tinting,
 * and the Advanced subpage) attached to the Appearance panel.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include "shell/cc-panel.h"

G_BEGIN_DECLS

#define CC_TYPE_TURTLE_APPEARANCE (cc_turtle_appearance_get_type ())
G_DECLARE_FINAL_TYPE (CcTurtleAppearance, cc_turtle_appearance, CC, TURTLE_APPEARANCE, GObject)

CcTurtleAppearance *cc_turtle_appearance_attach (CcPanel             *panel,
                                                 AdwPreferencesPage  *page,
                                                 AdwPreferencesGroup *appearance_group);

/* Hidden while the shell sets the accent for app tinting. */
void cc_turtle_appearance_set_accent_group (CcTurtleAppearance *self,
                                            GtkWidget          *accent_group);

/* Opens Shell Appearance → Advanced; `focus` "dimming" or "seam" (or NULL)
 * scrolls to Background Window Dimming or Workspace Seam. */
void cc_turtle_appearance_open_advanced (CcTurtleAppearance *self,
                                         const char         *focus);

G_END_DECLS
