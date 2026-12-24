/* cc-turtle-extensions-page.c
 *
 * Turtle Settings → Extensions: Turtle Extensions installed in the running
 * Turtle Shell (org.gnome.Shell.Turtle.Extensions on org.gnome.Shell).
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-extensions-page.h"
#include "cc-turtle-resources.h"

#include <glib/gi18n.h>
#include <string.h>

#define BUS_NAME "org.gnome.Shell"
#define OBJECT_PATH "/org/gnome/Shell/Turtle/Extensions"
#define INTERFACE "org.gnome.Shell.Turtle.Extensions"
#define EXTENSIONS_SCHEMA "org.gnome.shell.turtle.extensions"
#define EXTENSIONS_SITE_URI "https://extensions.turtleos.org"

#define CANCELLED_ERROR "org.gnome.Shell.Turtle.Extensions.Error.Cancelled"
#define SHORT_TIMEOUT_MS (30 * 1000)
/* Installs wait for the user to answer Turtle Shell's dialog. */
#define LONG_TIMEOUT_MS (10 * 60 * 1000)

struct _CcTurtleExtensionsPanel {
    CcPanel parent_instance;

    AdwToastOverlay *toast_overlay;
    AdwBanner *unavailable_banner;
    AdwBanner *safe_mode_banner;
    AdwPreferencesPage *page;
    AdwSwitchRow *auto_update_row;
    GtkButton *check_button;
    AdwPreferencesGroup *installed_group;
    GtkListBox *list_box;
    GtkMenuButton *install_button;

    GDBusProxy *proxy;
    GCancellable *cancellable;
    GSettings *settings;
    guint refresh_id;
    GHashTable *expanded; /* ids of expanded rows, kept across refreshes */
    gboolean updating;
    gboolean checking; /* an update check is running */
};

CC_PANEL_REGISTER (CcTurtleExtensionsPanel, cc_turtle_extensions_panel)

static void refresh (CcTurtleExtensionsPanel *self);

/* ---- Helpers ------------------------------------------------------------ */

static void
toast (CcTurtleExtensionsPanel *self, const char *text)
{
    AdwToast *t = adw_toast_new (text);
    /* Names and errors can have "&" or "<" in them. */
    adw_toast_set_use_markup (t, FALSE);
    adw_toast_set_timeout (t, 5);
    adw_toast_overlay_add_toast (self->toast_overlay, t);
}

static const char *
lookup_string (GVariant *dict, const char *key)
{
    const char *value = NULL;
    if (!g_variant_lookup (dict, key, "&s", &value))
        return "";
    return value;
}

static gboolean
lookup_bool (GVariant *dict, const char *key)
{
    gboolean value = FALSE;
    g_variant_lookup (dict, key, "b", &value);
    return value;
}

static gboolean
refresh_timeout (gpointer data)
{
    CcTurtleExtensionsPanel *self = data;

    self->refresh_id = 0;
    refresh (self);
    return G_SOURCE_REMOVE;
}

/* Coalesces the shell's change signals. */
static void
queue_refresh (CcTurtleExtensionsPanel *self)
{
    if (self->refresh_id != 0)
        return;
    self->refresh_id = g_timeout_add (150, refresh_timeout, self);
}

typedef struct {
    CcTurtleExtensionsPanel *self; /* not a reference: calls are cancelled in dispose */
    char *what;
    char *success;
} CallData;

static void
call_data_free (CallData *data)
{
    g_free (data->what);
    g_free (data->success);
    g_free (data);
}

G_DEFINE_AUTOPTR_CLEANUP_FUNC (CallData, call_data_free)

static void
on_call_done (GObject *source, GAsyncResult *res, gpointer user_data)
{
    g_autoptr(CallData) data = user_data;
    g_autoptr(GError) error = NULL;
    g_autoptr(GVariant) ret = NULL;

    ret = g_dbus_proxy_call_finish (G_DBUS_PROXY (source), res, &error);
    if (g_error_matches (error, G_IO_ERROR, G_IO_ERROR_CANCELLED))
        return;

    if (error != NULL) {
        g_autofree char *name = g_dbus_error_get_remote_error (error);
        g_autofree char *text = NULL;

        /* Saying no in Turtle Shell's dialog isn't an error. */
        if (g_strcmp0 (name, CANCELLED_ERROR) != 0) {
            g_dbus_error_strip_remote_error (error);
            text = g_strdup_printf ("%s: %s", data->what, error->message);
            toast (data->self, text);
        }
    } else if (data->success != NULL) {
        const char *id = NULL;
        if (ret != NULL && g_variant_is_of_type (ret, G_VARIANT_TYPE ("(s)")))
            g_variant_get (ret, "(&s)", &id);
        if (id != NULL && *id != '\0') {
            /* "Installed: com.example.pomodoro" */
            g_autofree char *text = g_strdup_printf ("%s: %s", data->success, id);
            toast (data->self, text);
        } else {
            toast (data->self, data->success);
        }
    }
    queue_refresh (data->self);
}

/* Calls a method of the shell; errors (and success, if given) show as
 * toasts, and the list is read again. */
static void
call (CcTurtleExtensionsPanel *self, const char *method, GVariant *params,
      int timeout_ms, const char *what, const char *success)
{
    CallData *data;

    if (self->proxy == NULL) {
        if (params != NULL)
            g_variant_unref (g_variant_ref_sink (params));
        toast (self, _("Turtle Shell isn’t running"));
        return;
    }

    data = g_new0 (CallData, 1);
    data->self = self;
    data->what = g_strdup (what);
    data->success = g_strdup (success);
    g_dbus_proxy_call (self->proxy, method, params, G_DBUS_CALL_FLAGS_NO_AUTO_START,
                       timeout_ms, self->cancellable, on_call_done, data);
}

static const char *
id_of (GtkWidget *widget)
{
    return g_object_get_data (G_OBJECT (widget), "extension-id");
}

static void
set_id (gpointer object, const char *id)
{
    g_object_set_data_full (G_OBJECT (object), "extension-id", g_strdup (id), g_free);
}

/* ---- Row actions -------------------------------------------------------- */

static void
on_enable_toggled (GtkSwitch *sw, GParamSpec *pspec, CcTurtleExtensionsPanel *self)
{
    gboolean active = gtk_switch_get_active (sw);

    if (self->updating)
        return;
    call (self, active ? "Enable" : "Disable", g_variant_new ("(s)", id_of (GTK_WIDGET (sw))),
          active ? LONG_TIMEOUT_MS : SHORT_TIMEOUT_MS,
          active ? _("Couldn’t enable the extension") : _("Couldn’t disable the extension"), NULL);
}

/* Automatic Updates is the positive form of the shell's disableUpdates:
 * the switch on means updates are not disabled. */
static void
on_automatic_updates_toggled (AdwSwitchRow *row, GParamSpec *pspec, CcTurtleExtensionsPanel *self)
{
    if (self->updating)
        return;
    call (self, "SetDisableUpdates",
          g_variant_new ("(sb)", id_of (GTK_WIDGET (row)), !adw_switch_row_get_active (row)),
          SHORT_TIMEOUT_MS, _("Couldn’t change updates"), NULL);
}

static void
on_auto_reload_toggled (AdwSwitchRow *row, GParamSpec *pspec, CcTurtleExtensionsPanel *self)
{
    if (self->updating)
        return;
    call (self, "SetAutoReload",
          g_variant_new ("(sb)", id_of (GTK_WIDGET (row)), adw_switch_row_get_active (row)),
          SHORT_TIMEOUT_MS, _("Couldn’t change Auto Reload"), NULL);
}

static void
on_reload_clicked (GtkButton *button, CcTurtleExtensionsPanel *self)
{
    call (self, "Reload", g_variant_new ("(s)", id_of (GTK_WIDGET (button))),
          LONG_TIMEOUT_MS, _("Couldn’t reload the extension"), _("Reloaded"));
}

static void
on_update_clicked (GtkButton *button, CcTurtleExtensionsPanel *self)
{
    call (self, "Update", g_variant_new ("(s)", id_of (GTK_WIDGET (button))),
          LONG_TIMEOUT_MS, _("Couldn’t update the extension"), _("Updated"));
}

/* Logs: a dialog with the extension's last lines. */
static void
on_logs_ready (GObject *source, GAsyncResult *res, gpointer user_data)
{
    g_autoptr(CallData) data = user_data;
    g_autoptr(GError) error = NULL;
    g_autoptr(GVariant) ret = NULL;
    g_autoptr(GVariant) lines = NULL;
    g_autoptr(GString) text = g_string_new (NULL);
    GVariantIter iter;
    const char *line;
    AdwDialog *dialog;
    GtkWidget *toolbar, *header, *scrolled, *view;

    ret = g_dbus_proxy_call_finish (G_DBUS_PROXY (source), res, &error);
    if (g_error_matches (error, G_IO_ERROR, G_IO_ERROR_CANCELLED))
        return;
    if (error != NULL) {
        g_autofree char *msg = NULL;
        g_dbus_error_strip_remote_error (error);
        msg = g_strdup_printf ("%s: %s", data->what, error->message);
        toast (data->self, msg);
        return;
    }

    lines = g_variant_get_child_value (ret, 0);
    g_variant_iter_init (&iter, lines);
    while (g_variant_iter_next (&iter, "&s", &line))
        g_string_append_printf (text, "%s\n", line);
    if (text->len == 0)
        g_string_append (text, _("Nothing logged yet."));

    view = gtk_text_view_new ();
    gtk_text_view_set_editable (GTK_TEXT_VIEW (view), FALSE);
    gtk_text_view_set_monospace (GTK_TEXT_VIEW (view), TRUE);
    gtk_text_view_set_wrap_mode (GTK_TEXT_VIEW (view), GTK_WRAP_WORD_CHAR);
    gtk_text_view_set_left_margin (GTK_TEXT_VIEW (view), 12);
    gtk_text_view_set_right_margin (GTK_TEXT_VIEW (view), 12);
    gtk_text_view_set_top_margin (GTK_TEXT_VIEW (view), 12);
    gtk_text_view_set_bottom_margin (GTK_TEXT_VIEW (view), 12);
    gtk_text_buffer_set_text (gtk_text_view_get_buffer (GTK_TEXT_VIEW (view)), text->str, -1);

    scrolled = gtk_scrolled_window_new ();
    gtk_scrolled_window_set_child (GTK_SCROLLED_WINDOW (scrolled), view);
    gtk_widget_set_vexpand (scrolled, TRUE);

    header = adw_header_bar_new ();
    toolbar = adw_toolbar_view_new ();
    adw_toolbar_view_add_top_bar (ADW_TOOLBAR_VIEW (toolbar), header);
    adw_toolbar_view_set_content (ADW_TOOLBAR_VIEW (toolbar), scrolled);

    dialog = adw_dialog_new ();
    adw_dialog_set_title (dialog, data->success != NULL ? data->success /* its name */ : _("Log"));
    adw_dialog_set_content_width (dialog, 640);
    adw_dialog_set_content_height (dialog, 480);
    adw_dialog_set_child (dialog, toolbar);
    adw_dialog_present (dialog, GTK_WIDGET (data->self));
}

static void
on_logs_clicked (GtkButton *button, CcTurtleExtensionsPanel *self)
{
    CallData *data;

    if (self->proxy == NULL)
        return;
    data = g_new0 (CallData, 1);
    data->self = self;
    data->what = g_strdup (_("Couldn’t read the log"));
    data->success = g_strdup (g_object_get_data (G_OBJECT (button), "extension-name"));
    g_dbus_proxy_call (self->proxy, "GetLogs", g_variant_new ("(s)", id_of (GTK_WIDGET (button))),
                       G_DBUS_CALL_FLAGS_NO_AUTO_START, SHORT_TIMEOUT_MS, self->cancellable,
                       on_logs_ready, data);
}

/* Uninstall, after asking. */
static void
on_uninstall_response (AdwAlertDialog *dialog, const char *response, CcTurtleExtensionsPanel *self)
{
    if (g_strcmp0 (response, "uninstall") != 0)
        return;
    call (self, "Uninstall", g_variant_new ("(s)", id_of (GTK_WIDGET (dialog))),
          SHORT_TIMEOUT_MS, _("Couldn’t uninstall the extension"), _("Uninstalled"));
}

static void
on_uninstall_clicked (GtkButton *button, CcTurtleExtensionsPanel *self)
{
    const char *name = g_object_get_data (G_OBJECT (button), "extension-name");
    gboolean local = GPOINTER_TO_INT (g_object_get_data (G_OBJECT (button), "extension-local"));
    AdwDialog *dialog;

    dialog = adw_alert_dialog_new (local ? _("Unlink Extension?") : _("Uninstall Extension?"), NULL);
    adw_alert_dialog_format_body (ADW_ALERT_DIALOG (dialog),
                                  local
                                  ? _("“%s” stops running and its controls leave the top bar and quick settings. Its folder is kept.")
                                  : _("“%s” is removed with its settings, and its controls leave the top bar and quick settings."),
                                  name);
    adw_alert_dialog_add_responses (ADW_ALERT_DIALOG (dialog),
                                    "cancel", _("_Cancel"),
                                    "uninstall", local ? _("_Unlink") : _("_Uninstall"),
                                    NULL);
    adw_alert_dialog_set_response_appearance (ADW_ALERT_DIALOG (dialog), "uninstall",
                                              ADW_RESPONSE_DESTRUCTIVE);
    adw_alert_dialog_set_default_response (ADW_ALERT_DIALOG (dialog), "cancel");
    adw_alert_dialog_set_close_response (ADW_ALERT_DIALOG (dialog), "cancel");
    set_id (dialog, id_of (GTK_WIDGET (button)));
    g_signal_connect_object (dialog, "response", G_CALLBACK (on_uninstall_response), self, 0);
    adw_dialog_present (dialog, GTK_WIDGET (self));
}

/* ---- Rows --------------------------------------------------------------- */

/* Marks a row's control by what it does, for keeping the focus on it. */
static void
set_control (gpointer object, const char *id, GCallback callback)
{
    set_id (object, id);
    g_object_set_data (G_OBJECT (object), "extension-control", callback);
}

static GtkWidget *
action_button (const char *label, const char *id, GCallback callback, CcTurtleExtensionsPanel *self)
{
    GtkWidget *button = gtk_button_new_with_mnemonic (label);

    gtk_widget_set_valign (button, GTK_ALIGN_CENTER);
    set_control (button, id, callback);
    g_signal_connect_object (button, "clicked", callback, self, 0);
    return button;
}

static GtkWidget *
info_row (const char *title, const char *subtitle)
{
    GtkWidget *row = adw_action_row_new ();

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    adw_action_row_set_subtitle (ADW_ACTION_ROW (row), subtitle);
    adw_action_row_set_subtitle_selectable (ADW_ACTION_ROW (row), TRUE);
    adw_preferences_row_set_use_markup (ADW_PREFERENCES_ROW (row), FALSE);
    return row;
}

static void
on_expanded_changed (AdwExpanderRow *row, GParamSpec *pspec, CcTurtleExtensionsPanel *self)
{
    const char *id = id_of (GTK_WIDGET (row));

    if (self->updating)
        return;
    if (adw_expander_row_get_expanded (row))
        g_hash_table_add (self->expanded, g_strdup (id));
    else
        g_hash_table_remove (self->expanded, id);
}

static GtkWidget *
create_row (CcTurtleExtensionsPanel *self, GVariant *ext)
{
    const char *id = lookup_string (ext, "id");
    const char *name = lookup_string (ext, "name");
    const char *version = lookup_string (ext, "version");
    const char *state = lookup_string (ext, "state");
    const char *error = lookup_string (ext, "error");
    const char *last_error = lookup_string (ext, "lastError");
    const char *source = lookup_string (ext, "sourceType");
    const char *description = lookup_string (ext, "description");
    const char *update = lookup_string (ext, "updateAvailable");
    gboolean enabled = lookup_bool (ext, "enabled");
    gboolean local = g_strcmp0 (source, "local") == 0;
    gboolean github = g_strcmp0 (source, "github") == 0;
    g_autofree char *subtitle = NULL;
    const char *source_label, *badge_class = "error";
    GtkWidget *row, *sw, *badge = NULL, *child, *button;

    if (local)
        source_label = _("Linked folder");
    else if (github)
        source_label = "GitHub";
    else if (g_strcmp0 (source, "file") == 0)
        source_label = _("Extension file");
    else
        source_label = _("Installed by hand");

    row = adw_expander_row_new ();
    set_id (row, id);
    adw_preferences_row_set_use_markup (ADW_PREFERENCES_ROW (row), FALSE);
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), *name ? name : id);
    subtitle = *version ? g_strdup_printf ("%s · %s", version, source_label) : g_strdup (source_label);
    adw_expander_row_set_subtitle (ADW_EXPANDER_ROW (row), subtitle);

    /* A badge for what needs attention. */
    if (g_strcmp0 (state, "error") == 0)
        badge = gtk_label_new (_("Error"));
    else if (g_strcmp0 (state, "incompatible") == 0)
        badge = gtk_label_new (_("Incompatible"));
    else if (*update) {
        badge = gtk_label_new (_("Update Available"));
        badge_class = "accent";
    }
    if (badge != NULL) {
        gtk_widget_set_valign (badge, GTK_ALIGN_CENTER);
        gtk_widget_add_css_class (badge, "caption");
        gtk_widget_add_css_class (badge, badge_class);
        adw_expander_row_add_suffix (ADW_EXPANDER_ROW (row), badge);
    }

    sw = gtk_switch_new ();
    gtk_widget_set_valign (sw, GTK_ALIGN_CENTER);
    gtk_switch_set_active (GTK_SWITCH (sw), enabled);
    gtk_widget_set_sensitive (sw, g_strcmp0 (state, "incompatible") != 0);
    gtk_accessible_update_property (GTK_ACCESSIBLE (sw), GTK_ACCESSIBLE_PROPERTY_LABEL, name, -1);
    set_control (sw, id, G_CALLBACK (on_enable_toggled));
    g_signal_connect_object (sw, "notify::active", G_CALLBACK (on_enable_toggled), self, 0);
    adw_expander_row_add_suffix (ADW_EXPANDER_ROW (row), sw);

    if (*description) {
        child = info_row (_("Description"), description);
        adw_expander_row_add_row (ADW_EXPANDER_ROW (row), child);
    }
    if (*error) {
        child = info_row (_("Error"), error);
        gtk_widget_add_css_class (child, "error");
        adw_expander_row_add_row (ADW_EXPANDER_ROW (row), child);
    } else if (*last_error) {
        child = info_row (_("Last Error"), last_error);
        adw_expander_row_add_row (ADW_EXPANDER_ROW (row), child);
    }

    if (local) {
        child = info_row (_("Folder"), lookup_string (ext, "path"));
        button = action_button (_("_Reload"), id, G_CALLBACK (on_reload_clicked), self);
        adw_action_row_add_suffix (ADW_ACTION_ROW (child), button);
        adw_expander_row_add_row (ADW_EXPANDER_ROW (row), child);

        child = adw_switch_row_new ();
        adw_preferences_row_set_title (ADW_PREFERENCES_ROW (child), _("Auto Reload"));
        adw_action_row_set_subtitle (ADW_ACTION_ROW (child), _("Reload whenever a file in the folder changes"));
        adw_switch_row_set_active (ADW_SWITCH_ROW (child), lookup_bool (ext, "autoReload"));
        set_control (child, id, G_CALLBACK (on_auto_reload_toggled));
        g_signal_connect_object (child, "notify::active", G_CALLBACK (on_auto_reload_toggled), self, 0);
        adw_expander_row_add_row (ADW_EXPANDER_ROW (row), child);
    }

    if (github) {
        g_autofree char *where = g_strdup_printf ("github.com/%s · %s",
                                                  lookup_string (ext, "repo"),
                                                  lookup_string (ext, "tag"));
        gboolean pinned = lookup_bool (ext, "pinned");

        child = info_row (_("Source"), where);
        adw_expander_row_add_row (ADW_EXPANDER_ROW (row), child);

        if (*update) {
            g_autofree char *text = g_strdup_printf (_("Version %s is available"), update);
            child = info_row (_("Update Available"), text);
            button = action_button (_("_Update"), id, G_CALLBACK (on_update_clicked), self);
            gtk_widget_add_css_class (button, "suggested-action");
            adw_action_row_add_suffix (ADW_ACTION_ROW (child), button);
            adw_expander_row_add_row (ADW_EXPANDER_ROW (row), child);
        }

        child = adw_switch_row_new ();
        adw_preferences_row_set_title (ADW_PREFERENCES_ROW (child), _("Automatic Updates"));
        if (pinned) {
            g_autofree char *text = g_strdup_printf (_("Pinned to %s"), lookup_string (ext, "tag"));
            adw_preferences_row_set_use_markup (ADW_PREFERENCES_ROW (child), FALSE);
            adw_action_row_set_subtitle (ADW_ACTION_ROW (child), text);
            adw_switch_row_set_active (ADW_SWITCH_ROW (child), FALSE);
            gtk_widget_set_sensitive (child, FALSE);
        } else {
            adw_action_row_set_subtitle (ADW_ACTION_ROW (child), _("Install new versions when they are released"));
            adw_switch_row_set_active (ADW_SWITCH_ROW (child), !lookup_bool (ext, "disableUpdates"));
        }
        set_control (child, id, G_CALLBACK (on_automatic_updates_toggled));
        g_signal_connect_object (child, "notify::active", G_CALLBACK (on_automatic_updates_toggled), self, 0);
        adw_expander_row_add_row (ADW_EXPANDER_ROW (row), child);
    }

    /* Logs and Uninstall. */
    child = info_row (_("ID"), id);
    gtk_widget_add_css_class (child, "property");
    button = action_button (_("View _Logs"), id, G_CALLBACK (on_logs_clicked), self);
    g_object_set_data_full (G_OBJECT (button), "extension-name", g_strdup (*name ? name : id), g_free);
    adw_action_row_add_suffix (ADW_ACTION_ROW (child), button);
    button = action_button (local ? _("U_nlink") : _("U_ninstall"), id,
                            G_CALLBACK (on_uninstall_clicked), self);
    gtk_widget_add_css_class (button, "destructive-action");
    g_object_set_data_full (G_OBJECT (button), "extension-name", g_strdup (*name ? name : id), g_free);
    g_object_set_data (G_OBJECT (button), "extension-local", GINT_TO_POINTER (local));
    adw_action_row_add_suffix (ADW_ACTION_ROW (child), button);
    adw_expander_row_add_row (ADW_EXPANDER_ROW (row), child);

    adw_expander_row_set_expanded (ADW_EXPANDER_ROW (row), g_hash_table_contains (self->expanded, id));
    g_signal_connect_object (row, "notify::expanded", G_CALLBACK (on_expanded_changed), self, 0);
    return row;
}

static GtkWidget *
placeholder_row (void)
{
    GtkWidget *row = adw_action_row_new ();

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), _("No Extensions"));
    adw_action_row_set_subtitle (ADW_ACTION_ROW (row),
                                 _("Browse extensions.turtleos.org or install from a file, folder, or GitHub"));
    gtk_list_box_row_set_activatable (GTK_LIST_BOX_ROW (row), FALSE);
    return row;
}

static void
set_available (CcTurtleExtensionsPanel *self, gboolean available)
{
    adw_banner_set_revealed (self->unavailable_banner, !available);
    gtk_widget_set_sensitive (GTK_WIDGET (self->installed_group), available);
    gtk_widget_set_sensitive (GTK_WIDGET (self->check_button), available && !self->checking);
    gtk_widget_set_sensitive (GTK_WIDGET (self->install_button), available);
    if (!available)
        adw_banner_set_revealed (self->safe_mode_banner, FALSE);
}

static GtkWidget *
find_control (GtkWidget *widget, gpointer control)
{
    if (g_object_get_data (G_OBJECT (widget), "extension-control") == control)
        return widget;
    for (GtkWidget *child = gtk_widget_get_first_child (widget);
         child != NULL;
         child = gtk_widget_get_next_sibling (child)) {
        GtkWidget *found = find_control (child, control);

        if (found != NULL)
            return found;
    }
    return NULL;
}

/* The rows are made again on every refresh: which extension's row has the
 * focus (NULL for none), and which of its controls. */
static char *
get_focused_control (CcTurtleExtensionsPanel *self, gpointer *control)
{
    GtkRoot *root = gtk_widget_get_root (GTK_WIDGET (self));
    GtkWidget *widget = root != NULL ? gtk_root_get_focus (root) : NULL;

    *control = NULL;
    if (widget == NULL || !gtk_widget_is_ancestor (widget, GTK_WIDGET (self->list_box)))
        return NULL;
    for (; widget != GTK_WIDGET (self->list_box); widget = gtk_widget_get_parent (widget)) {
        if (*control == NULL)
            *control = g_object_get_data (G_OBJECT (widget), "extension-control");
        if (gtk_widget_get_parent (widget) == GTK_WIDGET (self->list_box))
            return g_strdup (id_of (widget));
    }
    return NULL;
}

static void
focus_control (CcTurtleExtensionsPanel *self, const char *id, gpointer control)
{
    for (GtkWidget *row = gtk_widget_get_first_child (GTK_WIDGET (self->list_box));
         row != NULL;
         row = gtk_widget_get_next_sibling (row)) {
        GtkWidget *widget;

        if (g_strcmp0 (id_of (row), id) != 0)
            continue;
        widget = control != NULL ? find_control (row, control) : NULL;
        if (widget == NULL || !gtk_widget_grab_focus (widget))
            gtk_widget_child_focus (row, GTK_DIR_TAB_FORWARD);
        return;
    }
}

static void
on_list_ready (GObject *source, GAsyncResult *res, gpointer user_data)
{
    CcTurtleExtensionsPanel *self = user_data;
    g_autoptr(GError) error = NULL;
    g_autoptr(GVariant) ret = NULL;
    g_autoptr(GVariant) list = NULL;
    g_autoptr(GVariant) safe_mode = NULL;
    g_autofree char *focused_id = NULL;
    gpointer focused_control;
    GVariantIter iter;
    GVariant *ext;
    gsize n = 0;

    ret = g_dbus_proxy_call_finish (G_DBUS_PROXY (source), res, &error);
    if (g_error_matches (error, G_IO_ERROR, G_IO_ERROR_CANCELLED))
        return;
    if (error != NULL) {
        /* Not running, or a shell without Turtle Extensions. */
        set_available (self, FALSE);
        return;
    }
    set_available (self, TRUE);

    safe_mode = g_dbus_proxy_get_cached_property (self->proxy, "SafeMode");
    adw_banner_set_revealed (self->safe_mode_banner,
                             safe_mode != NULL && g_variant_get_boolean (safe_mode));

    self->updating = TRUE;
    focused_id = get_focused_control (self, &focused_control);
    gtk_list_box_remove_all (self->list_box);
    list = g_variant_get_child_value (ret, 0);
    g_variant_iter_init (&iter, list);
    while ((ext = g_variant_iter_next_value (&iter)) != NULL) {
        gtk_list_box_append (self->list_box, create_row (self, ext));
        g_variant_unref (ext);
        n++;
    }
    if (n == 0)
        gtk_list_box_append (self->list_box, placeholder_row ());
    gtk_widget_set_visible (GTK_WIDGET (self->list_box), TRUE);
    if (focused_id != NULL)
        focus_control (self, focused_id, focused_control);
    self->updating = FALSE;
}

static void
refresh (CcTurtleExtensionsPanel *self)
{
    if (self->proxy == NULL)
        return;
    if (g_dbus_proxy_get_name_owner (self->proxy) == NULL) {
        set_available (self, FALSE);
        return;
    }
    g_dbus_proxy_call (self->proxy, "ListExtensions", NULL, G_DBUS_CALL_FLAGS_NO_AUTO_START,
                       SHORT_TIMEOUT_MS, self->cancellable, on_list_ready, self);
}

/* ---- The shell ---------------------------------------------------------- */

static void
on_proxy_signal (GDBusProxy *proxy, const char *sender, const char *signal_name,
                 GVariant *parameters, CcTurtleExtensionsPanel *self)
{
    if (g_strcmp0 (signal_name, "ExtensionChanged") == 0)
        queue_refresh (self);
}

static void
on_name_owner_changed (CcTurtleExtensionsPanel *self)
{
    /* The shell restarted (or went away): its properties are stale. */
    queue_refresh (self);
}

static void
on_proxy_ready (GObject *source, GAsyncResult *res, gpointer user_data)
{
    CcTurtleExtensionsPanel *self = user_data;
    g_autoptr(GError) error = NULL;
    GDBusProxy *proxy;

    proxy = g_dbus_proxy_new_for_bus_finish (res, &error);
    if (g_error_matches (error, G_IO_ERROR, G_IO_ERROR_CANCELLED))
        return;
    if (proxy == NULL) {
        g_warning ("Can't talk to Turtle Shell: %s", error->message);
        set_available (self, FALSE);
        return;
    }
    self->proxy = proxy;
    g_signal_connect_object (proxy, "g-signal", G_CALLBACK (on_proxy_signal), self, 0);
    g_signal_connect_object (proxy, "notify::g-name-owner", G_CALLBACK (on_name_owner_changed),
                             self, G_CONNECT_SWAPPED);
    refresh (self);
}

/* ---- Updates ------------------------------------------------------------ */

static void
on_check_ready (GObject *source, GAsyncResult *res, gpointer user_data)
{
    CcTurtleExtensionsPanel *self = user_data;
    g_autoptr(GError) error = NULL;
    g_autoptr(GVariant) ret = NULL;
    g_autoptr(GVariant) updates = NULL;
    gsize n;

    ret = g_dbus_proxy_call_finish (G_DBUS_PROXY (source), res, &error);
    if (g_error_matches (error, G_IO_ERROR, G_IO_ERROR_CANCELLED))
        return;
    self->checking = FALSE;
    gtk_widget_set_sensitive (GTK_WIDGET (self->check_button),
                              g_dbus_proxy_get_name_owner (self->proxy) != NULL);
    if (error != NULL) {
        g_autofree char *text = NULL;
        g_dbus_error_strip_remote_error (error);
        text = g_strdup_printf (_("Couldn’t check for updates: %s"), error->message);
        toast (self, text);
        return;
    }
    updates = g_variant_get_child_value (ret, 0);
    n = g_variant_n_children (updates);
    if (n == 0) {
        toast (self, _("All extensions are up to date"));
    } else {
        g_autofree char *text = g_strdup_printf (ngettext ("%zu update available",
                                                           "%zu updates available", n), n);
        toast (self, text);
    }
    queue_refresh (self);
}

static void
on_check_clicked (CcTurtleExtensionsPanel *self)
{
    if (self->proxy == NULL || self->checking)
        return;
    self->checking = TRUE;
    gtk_widget_set_sensitive (GTK_WIDGET (self->check_button), FALSE);
    g_dbus_proxy_call (self->proxy, "CheckUpdates", NULL, G_DBUS_CALL_FLAGS_NO_AUTO_START,
                       LONG_TIMEOUT_MS, self->cancellable, on_check_ready, self);
}

/* ---- Installing --------------------------------------------------------- */

static GtkWindow *
toplevel (CcTurtleExtensionsPanel *self)
{
    GtkRoot *root = gtk_widget_get_root (GTK_WIDGET (self));
    return GTK_IS_WINDOW (root) ? GTK_WINDOW (root) : NULL;
}

static void
on_folder_chosen (GObject *source, GAsyncResult *res, gpointer user_data)
{
    CcTurtleExtensionsPanel *self = user_data;
    g_autoptr(GError) error = NULL;
    g_autoptr(GFile) folder = NULL;
    g_autofree char *path = NULL;

    folder = gtk_file_dialog_select_folder_finish (GTK_FILE_DIALOG (source), res, &error);
    if (folder == NULL)
        return; /* cancelled (or dismissed) */
    path = g_file_get_path (folder);
    if (path == NULL) {
        toast (self, _("Choose a local folder"));
        return;
    }
    call (self, "Link", g_variant_new ("(s)", path), LONG_TIMEOUT_MS,
          _("Couldn’t link the folder"), _("Linked"));
}

static void
install_folder_cb (GtkWidget *widget, const char *action_name, GVariant *parameter)
{
    CcTurtleExtensionsPanel *self = CC_TURTLE_EXTENSIONS_PANEL (widget);
    g_autoptr(GtkFileDialog) dialog = gtk_file_dialog_new ();

    gtk_file_dialog_set_title (dialog, _("Choose an Extension Folder"));
    gtk_file_dialog_set_accept_label (dialog, _("_Link"));
    gtk_file_dialog_select_folder (dialog, toplevel (self), self->cancellable, on_folder_chosen, self);
}

static void
on_file_chosen (GObject *source, GAsyncResult *res, gpointer user_data)
{
    CcTurtleExtensionsPanel *self = user_data;
    g_autoptr(GError) error = NULL;
    g_autoptr(GFile) file = NULL;
    g_autofree char *path = NULL;

    file = gtk_file_dialog_open_finish (GTK_FILE_DIALOG (source), res, &error);
    if (file == NULL)
        return;
    path = g_file_get_path (file);
    if (path == NULL) {
        toast (self, _("Choose a local file"));
        return;
    }
    call (self, "InstallFile", g_variant_new ("(ss)", path, ""), LONG_TIMEOUT_MS,
          _("Couldn’t install the extension"), _("Installed"));
}

static void
install_file_cb (GtkWidget *widget, const char *action_name, GVariant *parameter)
{
    CcTurtleExtensionsPanel *self = CC_TURTLE_EXTENSIONS_PANEL (widget);
    g_autoptr(GtkFileDialog) dialog = gtk_file_dialog_new ();
    g_autoptr(GtkFileFilter) filter = gtk_file_filter_new ();

    /* A .turtle-ext file is a renamed ZIP. */
    gtk_file_filter_set_name (filter, _("Turtle Extensions"));
    gtk_file_filter_add_suffix (filter, "turtle-ext");
    gtk_file_dialog_set_default_filter (dialog, filter);
    gtk_file_dialog_set_title (dialog, _("Choose a Turtle Extension"));
    gtk_file_dialog_set_accept_label (dialog, _("_Install"));
    gtk_file_dialog_open (dialog, toplevel (self), self->cancellable, on_file_chosen, self);
}

static void
on_github_response (AdwAlertDialog *dialog, const char *response, CcTurtleExtensionsPanel *self)
{
    AdwEntryRow *repo_row = g_object_get_data (G_OBJECT (dialog), "repo-row");
    AdwEntryRow *sha_row = g_object_get_data (G_OBJECT (dialog), "sha-row");
    g_autofree char *repo = NULL;
    g_autofree char *sha = NULL;

    if (g_strcmp0 (response, "install") != 0)
        return;
    repo = g_strstrip (g_strdup (gtk_editable_get_text (GTK_EDITABLE (repo_row))));
    sha = g_strstrip (g_strdup (gtk_editable_get_text (GTK_EDITABLE (sha_row))));
    toast (self, _("Downloading… Confirm the installation in Turtle Shell"));
    call (self, "InstallGitHub", g_variant_new ("(ss)", repo, sha), LONG_TIMEOUT_MS,
          _("Couldn’t install the extension"), _("Installed"));
}

static void
on_github_repo_changed (GtkEditable *editable, AdwAlertDialog *dialog)
{
    g_autofree char *text = g_strstrip (g_strdup (gtk_editable_get_text (editable)));
    const char *slash = strchr (text, '/');

    adw_alert_dialog_set_response_enabled (dialog, "install",
                                           slash != NULL && slash != text && slash[1] != '\0');
}

static void
install_github_cb (GtkWidget *widget, const char *action_name, GVariant *parameter)
{
    CcTurtleExtensionsPanel *self = CC_TURTLE_EXTENSIONS_PANEL (widget);
    AdwDialog *dialog;
    GtkWidget *list, *repo_row, *sha_row;

    dialog = adw_alert_dialog_new (_("Install from GitHub"),
                                   _("Follow a repository’s latest release with owner/repo, or pin one release with owner/repo@tag. The release needs a .turtle-ext asset."));
    list = gtk_list_box_new ();
    gtk_list_box_set_selection_mode (GTK_LIST_BOX (list), GTK_SELECTION_NONE);
    gtk_widget_add_css_class (list, "boxed-list");

    repo_row = adw_entry_row_new ();
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (repo_row), _("Repository (owner/repo[@tag])"));
    adw_entry_row_set_activates_default (ADW_ENTRY_ROW (repo_row), TRUE);
    gtk_list_box_append (GTK_LIST_BOX (list), repo_row);

    sha_row = adw_entry_row_new ();
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (sha_row), _("SHA-256 of the .turtle-ext (Optional)"));
    adw_entry_row_set_activates_default (ADW_ENTRY_ROW (sha_row), TRUE);
    gtk_list_box_append (GTK_LIST_BOX (list), sha_row);

    adw_alert_dialog_set_extra_child (ADW_ALERT_DIALOG (dialog), list);
    adw_alert_dialog_add_responses (ADW_ALERT_DIALOG (dialog),
                                    "cancel", _("_Cancel"),
                                    "install", _("_Install"),
                                    NULL);
    adw_alert_dialog_set_response_appearance (ADW_ALERT_DIALOG (dialog), "install",
                                              ADW_RESPONSE_SUGGESTED);
    adw_alert_dialog_set_response_enabled (ADW_ALERT_DIALOG (dialog), "install", FALSE);
    adw_alert_dialog_set_default_response (ADW_ALERT_DIALOG (dialog), "install");
    adw_alert_dialog_set_close_response (ADW_ALERT_DIALOG (dialog), "cancel");
    g_object_set_data (G_OBJECT (dialog), "repo-row", repo_row);
    g_object_set_data (G_OBJECT (dialog), "sha-row", sha_row);
    g_signal_connect_object (repo_row, "changed", G_CALLBACK (on_github_repo_changed), dialog, 0);
    g_signal_connect_object (dialog, "response", G_CALLBACK (on_github_response), self, 0);
    adw_dialog_present (dialog, GTK_WIDGET (self));
}

static void
on_browse_activated (CcTurtleExtensionsPanel *self)
{
    g_autoptr(GtkUriLauncher) launcher = gtk_uri_launcher_new (EXTENSIONS_SITE_URI);

    gtk_uri_launcher_launch (launcher, GTK_WINDOW (gtk_widget_get_native (GTK_WIDGET (self))),
                             NULL, NULL, NULL);
}

/* ---- Object ------------------------------------------------------------- */

static void
cc_turtle_extensions_panel_dispose (GObject *object)
{
    CcTurtleExtensionsPanel *self = CC_TURTLE_EXTENSIONS_PANEL (object);

    g_cancellable_cancel (self->cancellable);
    g_clear_handle_id (&self->refresh_id, g_source_remove);
    g_clear_object (&self->proxy);
    g_clear_object (&self->settings);

    G_OBJECT_CLASS (cc_turtle_extensions_panel_parent_class)->dispose (object);
}

static void
cc_turtle_extensions_panel_finalize (GObject *object)
{
    CcTurtleExtensionsPanel *self = CC_TURTLE_EXTENSIONS_PANEL (object);

    g_clear_object (&self->cancellable);
    g_clear_pointer (&self->expanded, g_hash_table_unref);

    G_OBJECT_CLASS (cc_turtle_extensions_panel_parent_class)->finalize (object);
}

static void
cc_turtle_extensions_panel_class_init (CcTurtleExtensionsPanelClass *klass)
{
    GObjectClass *object_class = G_OBJECT_CLASS (klass);
    GtkWidgetClass *widget_class = GTK_WIDGET_CLASS (klass);

    object_class->dispose = cc_turtle_extensions_panel_dispose;
    object_class->finalize = cc_turtle_extensions_panel_finalize;

    gtk_widget_class_set_template_from_resource (widget_class,
                                                 "/org/gnome/control-center/turtle/cc-turtle-extensions-page.ui");

    gtk_widget_class_bind_template_child (widget_class, CcTurtleExtensionsPanel, toast_overlay);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleExtensionsPanel, unavailable_banner);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleExtensionsPanel, safe_mode_banner);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleExtensionsPanel, page);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleExtensionsPanel, auto_update_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleExtensionsPanel, check_button);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleExtensionsPanel, installed_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleExtensionsPanel, list_box);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleExtensionsPanel, install_button);

    gtk_widget_class_bind_template_callback (widget_class, on_browse_activated);
    gtk_widget_class_bind_template_callback (widget_class, on_check_clicked);

    gtk_widget_class_install_action (widget_class, "extensions.install-folder", NULL, install_folder_cb);
    gtk_widget_class_install_action (widget_class, "extensions.install-file", NULL, install_file_cb);
    gtk_widget_class_install_action (widget_class, "extensions.install-github", NULL, install_github_cb);
}

static void
cc_turtle_extensions_panel_init (CcTurtleExtensionsPanel *self)
{
    GSettingsSchemaSource *source;
    g_autoptr(GSettingsSchema) schema = NULL;

    g_resources_register (cc_turtle_get_resource ());
    gtk_widget_init_template (GTK_WIDGET (self));

    self->cancellable = g_cancellable_new ();
    self->expanded = g_hash_table_new_full (g_str_hash, g_str_equal, g_free, NULL);

    source = g_settings_schema_source_get_default ();
    if (source != NULL)
        schema = g_settings_schema_source_lookup (source, EXTENSIONS_SCHEMA, TRUE);
    if (schema != NULL) {
        self->settings = g_settings_new (EXTENSIONS_SCHEMA);
        g_settings_bind (self->settings, "auto-update",
                         self->auto_update_row, "active",
                         G_SETTINGS_BIND_DEFAULT);
    } else {
        gtk_widget_set_sensitive (GTK_WIDGET (self->auto_update_row), FALSE);
    }

    set_available (self, FALSE);
    adw_banner_set_revealed (self->unavailable_banner, FALSE);
    /* Until there is a list: without rows it is only a line. */
    gtk_widget_set_visible (GTK_WIDGET (self->list_box), FALSE);

    g_dbus_proxy_new_for_bus (G_BUS_TYPE_SESSION,
                              G_DBUS_PROXY_FLAGS_DO_NOT_AUTO_START,
                              NULL, BUS_NAME, OBJECT_PATH, INTERFACE,
                              self->cancellable, on_proxy_ready, self);
}


