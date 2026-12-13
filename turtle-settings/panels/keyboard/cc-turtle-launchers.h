/* cc-turtle-launchers.h
 *
 * turtle-shell: Turtle Shell's launchers, keyboard shortcuts that open
 * apps (org.gnome.shell.turtle launchers; the shell side is
 * js/ui/turtle/launchers.js).
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include <gio/gio.h>

G_BEGIN_DECLS

#define CC_TURTLE_LAUNCHERS_SECTION_ID "turtle-launchers"

#define CC_TURTLE_LAUNCHER_OPEN "open"
#define CC_TURTLE_LAUNCHER_NEW_WINDOW "new-window"

/* Targets that aren't apps */
#define CC_TURTLE_LAUNCHER_HOME_FOLDER "home-folder"
#define CC_TURTLE_LAUNCHER_WEB_BROWSER "web-browser"
#define CC_TURTLE_LAUNCHER_EMAIL "email"

/* NULL when the shell has no launchers (not Turtle Shell, or an older one) */
GSettings *cc_turtle_launchers_settings_new (void);

/* "Calculator", "Calculator (New Window)", "Home Folder" */
char *cc_turtle_launcher_get_name (const char *target, const char *action);

/* The app's name, or the special target's ("Web Browser") */
char *cc_turtle_launcher_get_target_name (const char *target);

GIcon *cc_turtle_launcher_get_target_icon (const char *target);

/* Whether the action matters for this target (not for the home folder) */
gboolean cc_turtle_launcher_target_has_action (const char *target);

/* The launchers' targets and actions, in order (two NULL-terminated arrays) */
void cc_turtle_launchers_list (GSettings *settings, char ***targets, char ***actions);

gboolean cc_turtle_launchers_find (GSettings *settings, const char *target, const char *action);

/* NULL-terminated; empty when it has none or doesn't exist */
char **cc_turtle_launchers_get_accels (GSettings *settings, const char *target, const char *action,
                                       gboolean use_default, gboolean *found);

/* Sets a launcher's shortcuts, adding it at the end if it doesn't exist */
void cc_turtle_launchers_set_accels (GSettings *settings, const char *target, const char *action,
                                     const char *const *accels);

/* Replaces the launcher (old_target, old_action) in place with a new one,
 * or adds the new one when there's no old one */
void cc_turtle_launchers_replace (GSettings *settings, const char *old_target, const char *old_action,
                                  const char *target, const char *action, const char *const *accels);

void cc_turtle_launchers_remove (GSettings *settings, const char *target, const char *action);

/* Whether the launcher is one of the defaults */
gboolean cc_turtle_launchers_is_default (GSettings *settings, const char *target, const char *action);

/* Every target to choose from: the special ones, then the apps by name */
GListModel *cc_turtle_launchers_new_target_model (void);

G_END_DECLS
