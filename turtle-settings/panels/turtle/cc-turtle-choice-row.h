/* cc-turtle-choice-row.h
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

#pragma once

#include "cc-content-row.h"

G_BEGIN_DECLS

#define CC_TYPE_TURTLE_CHOICE_ROW (cc_turtle_choice_row_get_type ())
G_DECLARE_FINAL_TYPE (CcTurtleChoiceRow, cc_turtle_choice_row, CC, TURTLE_CHOICE_ROW, CcContentRow)

/* Adds an option (a picture, a radio, a title and an optional subtitle);
 * returns its index. `resource` is a single-color SVG or WebM drawn in the accent color. */
guint cc_turtle_choice_row_add_option (CcTurtleChoiceRow *self, const char *title, const char *subtitle,
                                       const char *resource);

/* Removes every option (to offer a different set). */
void cc_turtle_choice_row_remove_all (CcTurtleChoiceRow *self);

guint cc_turtle_choice_row_get_selected (CcTurtleChoiceRow *self);
void cc_turtle_choice_row_set_selected (CcTurtleChoiceRow *self, guint selected);

gboolean cc_turtle_choice_row_get_compact (CcTurtleChoiceRow *self);
void cc_turtle_choice_row_set_compact (CcTurtleChoiceRow *self, gboolean compact);

G_END_DECLS
