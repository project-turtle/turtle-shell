/* cc-turtle-rows.h
 *
 * Small row builders shared by Turtle Settings pages (Appearance, Windows,
 * Workspaces): sliders with units, segmented choices, navigation rows and
 * scoped Restore Defaults buttons. Rules: .agents/skills/turtle-design/
 * guides/settings.md.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include <adwaita.h>

G_BEGIN_DECLS

typedef enum {
    CC_TURTLE_UNIT_NONE,    /* a bare number (HCT tones) */
    CC_TURTLE_UNIT_PERCENT, /* a 0..1 value shown as 0%..100% */
    CC_TURTLE_UNIT_PX,
    CC_TURTLE_UNIT_MS,
} CcTurtleUnit;

/* Whether `settings` (may be NULL) has `key`. */
gboolean cc_turtle_settings_has_key (GSettings *settings, const char *key);

/* A new GSettings for `schema_id`, or NULL when it isn't installed. */
GSettings *cc_turtle_settings_new_if_installed (const char *schema_id);

/* Lets scrolling over `scale` scroll its page, instead of changing a setting
 * the pointer happens to pass. */
void cc_turtle_scale_ignore_scroll (GtkWidget *scale);

/* A slider row for an int or double key, applied live while dragging, with
 * its value shown in tabular numerals and `unit`. Dragging lands on
 * multiples of `step`. `lower`/`upper` are in the key's own units (0..1 for
 * percentages). */
GtkWidget *cc_turtle_scale_row_new (GSettings  *settings,
                                    const char *key,
                                    const char *title,
                                    const char *subtitle,
                                    double      lower,
                                    double      upper,
                                    double      step,
                                    CcTurtleUnit unit);

/* A row with a segmented choice (AdwToggleGroup) for a string key (one of
 * `values`) or a boolean key (`values` NULL: the first label is false, the
 * second true). `subtitles` (may be NULL) gives each choice's row subtitle. */
GtkWidget *cc_turtle_toggle_row_new (GSettings         *settings,
                                     const char        *key,
                                     const char        *title,
                                     const char *const *values,
                                     const char *const *labels,
                                     const char *const *subtitles);

/* A switch row bound to a boolean key. */
GtkWidget *cc_turtle_switch_row_new (GSettings  *settings,
                                     const char *key,
                                     const char *title,
                                     const char *subtitle);

/* An AdwExpanderRow whose enable switch is bound to a boolean key. It
 * starts collapsed; turning the switch on expands it. */
GtkWidget *cc_turtle_expander_row_new (GSettings  *settings,
                                       const char *key,
                                       const char *title,
                                       const char *subtitle);

/* An activatable row with a forward arrow (and `destination`, a dimmed
 * label before it, when it leads to another page, may be NULL). */
GtkWidget *cc_turtle_nav_row_new (const char *title,
                                  const char *subtitle,
                                  const char *destination);

/* Adds `keys` (NULL-terminated) of `settings` to the flat "Restore Defaults"
 * button in `group`'s header, creating it on first use. The button resets
 * only the keys given to it (missing keys are skipped). */
void cc_turtle_group_add_restore_defaults (AdwPreferencesGroup *group,
                                           GSettings           *settings,
                                           const char *const   *keys);

/* A new preferences group added to `page`. */
AdwPreferencesGroup *cc_turtle_group_new (AdwPreferencesPage *page,
                                          const char         *title,
                                          const char         *description);

/* A subpage: header bar plus a preferences page, as a navigation page. */
AdwNavigationPage *cc_turtle_subpage_new (const char          *title,
                                          AdwPreferencesPage **page);

/* Grabs the focus on the first focusable row of `group` once `nav_page`
 * is shown, which scrolls the group into view. */
void cc_turtle_focus_group_when_shown (AdwNavigationPage   *nav_page,
                                       AdwPreferencesGroup *group);

G_END_DECLS
