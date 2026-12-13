/* cc-turtle-launchers.c
 *
 * turtle-shell: Turtle Shell's launchers. org.gnome.shell.turtle launchers
 * is a list of (target, action, accelerators); a launcher is identified by
 * its target and action (an app can have an Open one and a New Window
 * one). See js/ui/turtle/launchers.js.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "config.h"

#include <gio/gdesktopappinfo.h>
#include <glib/gi18n.h>
#include <gtk/gtk.h>

#include "cc-turtle-launchers.h"

#define TURTLE_SCHEMA "org.gnome.shell.turtle"
#define LAUNCHERS_KEY "launchers"
#define LAUNCHERS_TYPE "a(ssas)"

GSettings *
cc_turtle_launchers_settings_new (void)
{
    GSettingsSchemaSource *source = g_settings_schema_source_get_default ();
    g_autoptr(GSettingsSchema) schema = NULL;

    if (!source)
        return NULL;

    schema = g_settings_schema_source_lookup (source, TURTLE_SCHEMA, TRUE);
    if (!schema || !g_settings_schema_has_key (schema, LAUNCHERS_KEY))
        return NULL;

    return g_settings_new_full (schema, NULL, NULL);
}

static const char *
special_scheme (const char *target)
{
    if (g_strcmp0 (target, CC_TURTLE_LAUNCHER_WEB_BROWSER) == 0)
        return "https";
    if (g_strcmp0 (target, CC_TURTLE_LAUNCHER_EMAIL) == 0)
        return "mailto";
    return NULL;
}

static gboolean
is_special (const char *target)
{
    return g_strcmp0 (target, CC_TURTLE_LAUNCHER_HOME_FOLDER) == 0 || special_scheme (target) != NULL;
}

char *
cc_turtle_launcher_get_target_name (const char *target)
{
    g_autoptr(GDesktopAppInfo) info = NULL;

    if (g_strcmp0 (target, CC_TURTLE_LAUNCHER_HOME_FOLDER) == 0)
        return g_strdup (_("Home Folder"));
    if (g_strcmp0 (target, CC_TURTLE_LAUNCHER_WEB_BROWSER) == 0)
        return g_strdup (_("Web Browser"));
    if (g_strcmp0 (target, CC_TURTLE_LAUNCHER_EMAIL) == 0)
        return g_strdup (_("Email"));

    info = target ? g_desktop_app_info_new (target) : NULL;
    if (info)
        return g_strdup (g_app_info_get_display_name (G_APP_INFO (info)));

    /* (not installed) */
    if (target && g_str_has_suffix (target, ".desktop"))
        return g_strndup (target, strlen (target) - strlen (".desktop"));
    return g_strdup (target ? target : "");
}

char *
cc_turtle_launcher_get_name (const char *target, const char *action)
{
    g_autofree char *name = cc_turtle_launcher_get_target_name (target);

    if (cc_turtle_launcher_target_has_action (target) && g_strcmp0 (action, CC_TURTLE_LAUNCHER_NEW_WINDOW) == 0)
        /* TRANSLATORS: a launcher that opens a new window of the app; %s is the app */
        return g_strdup_printf (_("%s (New Window)"), name);

    return g_steal_pointer (&name);
}

GIcon *
cc_turtle_launcher_get_target_icon (const char *target)
{
    const char *scheme = special_scheme (target);
    g_autoptr(GAppInfo) info = NULL;
    GIcon *icon;

    if (g_strcmp0 (target, CC_TURTLE_LAUNCHER_HOME_FOLDER) == 0)
        return g_themed_icon_new ("user-home");

    if (scheme)
        info = g_app_info_get_default_for_uri_scheme (scheme);
    else if (target)
        info = G_APP_INFO (g_desktop_app_info_new (target));

    icon = info ? g_app_info_get_icon (info) : NULL;
    if (icon)
        return g_object_ref (icon);

    return g_themed_icon_new ("application-x-executable");
}

gboolean
cc_turtle_launcher_target_has_action (const char *target)
{
    return g_strcmp0 (target, CC_TURTLE_LAUNCHER_HOME_FOLDER) != 0;
}

static GVariant *
get_list (GSettings *settings, gboolean use_default)
{
    return use_default ? g_settings_get_default_value (settings, LAUNCHERS_KEY)
                       : g_settings_get_value (settings, LAUNCHERS_KEY);
}

void
cc_turtle_launchers_list (GSettings *settings, char ***targets, char ***actions)
{
    g_autoptr(GVariant) list = get_list (settings, FALSE);
    g_autoptr(GStrvBuilder) target_builder = g_strv_builder_new ();
    g_autoptr(GStrvBuilder) action_builder = g_strv_builder_new ();
    GVariantIter iter;
    const char *target, *action;

    g_variant_iter_init (&iter, list);
    while (g_variant_iter_next (&iter, "(&s&s@as)", &target, &action, NULL)) {
        g_strv_builder_add (target_builder, target);
        g_strv_builder_add (action_builder, action);
    }

    *targets = g_strv_builder_end (target_builder);
    *actions = g_strv_builder_end (action_builder);
}

static gboolean
find_in (GVariant *list, const char *target, const char *action, char ***accels)
{
    GVariantIter iter;
    const char *t, *a;
    GVariant *value;

    g_variant_iter_init (&iter, list);
    while (g_variant_iter_next (&iter, "(&s&s@as)", &t, &a, &value)) {
        g_autoptr(GVariant) owned = value;

        if (g_str_equal (t, target) && g_str_equal (a, action)) {
            if (accels)
                *accels = g_variant_dup_strv (owned, NULL);
            return TRUE;
        }
    }

    return FALSE;
}

gboolean
cc_turtle_launchers_find (GSettings *settings, const char *target, const char *action)
{
    g_autoptr(GVariant) list = get_list (settings, FALSE);

    return find_in (list, target, action, NULL);
}

char **
cc_turtle_launchers_get_accels (GSettings *settings, const char *target, const char *action, gboolean use_default,
                                gboolean *found)
{
    g_autoptr(GVariant) list = get_list (settings, use_default);
    char **accels = NULL;
    gboolean exists;

    exists = find_in (list, target, action, &accels);
    if (found)
        *found = exists;

    return accels ? accels : g_new0 (char *, 1);
}

gboolean
cc_turtle_launchers_is_default (GSettings *settings, const char *target, const char *action)
{
    g_autoptr(GVariant) list = get_list (settings, TRUE);

    return find_in (list, target, action, NULL);
}

/* Writes the list with (old_target, old_action) replaced by the new
 * launcher (removed when target is NULL), or the new one added at the end
 * when there was no old one. */
static void
write_replacing (GSettings *settings, const char *old_target, const char *old_action, const char *target,
                 const char *action, const char *const *accels)
{
    g_autoptr(GVariant) list = get_list (settings, FALSE);
    g_auto(GVariantBuilder) builder = G_VARIANT_BUILDER_INIT (G_VARIANT_TYPE (LAUNCHERS_TYPE));
    const char *const empty[] = { NULL };
    gboolean replaced = FALSE;
    GVariantIter iter;
    const char *t, *a;
    GVariant *value;

    if (!accels)
        accels = empty;

    g_variant_iter_init (&iter, list);
    while (g_variant_iter_next (&iter, "(&s&s@as)", &t, &a, &value)) {
        g_autoptr(GVariant) owned = value;
        gboolean is_old = old_target && g_str_equal (t, old_target) && g_str_equal (a, old_action);
        gboolean is_new = target && g_str_equal (t, target) && g_str_equal (a, action);

        if (is_old || is_new) {
            /* (one launcher per target and action) */
            if (!replaced && target)
                g_variant_builder_add (&builder, "(ss^as)", target, action, accels);
            replaced = TRUE;
            continue;
        }
        g_variant_builder_add (&builder, "(ss@as)", t, a, owned);
    }

    if (!replaced && target)
        g_variant_builder_add (&builder, "(ss^as)", target, action, accels);

    g_settings_set_value (settings, LAUNCHERS_KEY, g_variant_builder_end (&builder));
}

void
cc_turtle_launchers_set_accels (GSettings *settings, const char *target, const char *action,
                                const char *const *accels)
{
    write_replacing (settings, target, action, target, action, accels);
}

void
cc_turtle_launchers_replace (GSettings *settings, const char *old_target, const char *old_action, const char *target,
                             const char *action, const char *const *accels)
{
    write_replacing (settings, old_target, old_action, target, action, accels);
}

void
cc_turtle_launchers_remove (GSettings *settings, const char *target, const char *action)
{
    write_replacing (settings, target, action, NULL, NULL, NULL);
}

static int
compare_app_names (gconstpointer a, gconstpointer b)
{
    GAppInfo *info_a = *(GAppInfo **) a;
    GAppInfo *info_b = *(GAppInfo **) b;

    return g_utf8_collate (g_app_info_get_display_name (info_a), g_app_info_get_display_name (info_b));
}

GListModel *
cc_turtle_launchers_new_target_model (void)
{
    g_autolist(GAppInfo) apps = g_app_info_get_all ();
    g_autoptr(GPtrArray) shown = g_ptr_array_new ();
    GtkStringList *model;

    model = gtk_string_list_new ((const char *const[]) {
        CC_TURTLE_LAUNCHER_HOME_FOLDER,
        CC_TURTLE_LAUNCHER_WEB_BROWSER,
        CC_TURTLE_LAUNCHER_EMAIL,
        NULL,
    });

    for (GList *l = apps; l; l = l->next) {
        GAppInfo *info = l->data;

        if (g_app_info_should_show (info) && g_app_info_get_id (info) && !is_special (g_app_info_get_id (info)))
            g_ptr_array_add (shown, info);
    }
    g_ptr_array_sort (shown, compare_app_names);

    for (guint i = 0; i < shown->len; i++)
        gtk_string_list_append (model, g_app_info_get_id (shown->pdata[i]));

    return G_LIST_MODEL (model);
}
