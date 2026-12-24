/* cc-bluetooth-obex.c
 *
 * turtle-shell: see cc-bluetooth-obex.h. Follows gnome-bluetooth's
 * bluetooth-settings-obexpush.c, Copyright (C) 2004-2008 Red Hat, Inc. and
 * (C) 2013 Intel Corporation, by Bastien Nocera <hadess@hadess.net> and Emilio
 * Pozuelo Monfort <emilio.pozuelo@collabora.co.uk>.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-bluetooth-obex.h"

#include <glib/gi18n.h>
#include <glib/gstdio.h>
#include <gsound.h>
#include <gtk/gtk.h>
#include <string.h>
#include <unistd.h>

#define OBEX_NAME "org.bluez.obex"
#define OBEX_PATH "/org/bluez/obex"
#define OBEX_MANAGER_INTERFACE "org.bluez.obex.AgentManager1"
#define OBEX_TRANSFER_INTERFACE "org.bluez.obex.Transfer1"
#define OBEX_SESSION_INTERFACE "org.bluez.obex.Session1"
#define AGENT_PATH "/org/gnome/share/agent"

#define ERROR_REJECTED "org.bluez.obex.Error.Rejected"

static const char AGENT_XML[] = "<node>"
                                "  <interface name='org.bluez.obex.Agent1'>"
                                "    <method name='Release'/>"
                                "    <method name='Cancel'/>"
                                "    <method name='AuthorizePush'>"
                                "      <arg name='transfer' type='o'/>"
                                "      <arg name='path' type='s' direction='out'/>"
                                "    </method>"
                                "  </interface>"
                                "</node>";

struct _CcBluetoothObex {
    GObject parent_instance;

    CcBluetoothStore *store;
    GCancellable *cancellable;
    GDBusConnection *bus;
    GDBusProxy *session_manager;
    guint object_id; /* set while receiving */
    guint watch_id;
};

G_DEFINE_FINAL_TYPE (CcBluetoothObex, cc_bluetooth_obex, G_TYPE_OBJECT)

/* ---- notifications ------------------------------------------------------- */

#define NOTIFICATIONS_NAME "org.freedesktop.Notifications"
#define NOTIFICATIONS_PATH "/org/freedesktop/Notifications"

/* The id of the action that was clicked, or NULL when it was closed or
 * couldn't be shown. Called once. */
typedef void (*NotificationFunc) (const char *action, gpointer data);

typedef struct {
    GDBusConnection *bus;
    guint id;
    guint action_id;
    guint closed_id;
    NotificationFunc func;
    gpointer data;
} Notification;

static void
notification_finish (Notification *notification, const char *action)
{
    g_dbus_connection_signal_unsubscribe (notification->bus, notification->action_id);
    g_dbus_connection_signal_unsubscribe (notification->bus, notification->closed_id);
    notification->func (action, notification->data);
    if (action != NULL)
        g_dbus_connection_call (notification->bus, NOTIFICATIONS_NAME, NOTIFICATIONS_PATH, NOTIFICATIONS_NAME,
                                "CloseNotification", g_variant_new ("(u)", notification->id), NULL,
                                G_DBUS_CALL_FLAGS_NONE, -1, NULL, NULL, NULL);
    g_object_unref (notification->bus);
    g_free (notification);
}

static void
on_notification_action (GDBusConnection *bus,
                        const char      *sender,
                        const char      *path,
                        const char      *interface,
                        const char      *signal,
                        GVariant        *parameters,
                        gpointer         data)
{
    Notification *notification = data;
    const char *action;
    guint id;

    if (!g_variant_is_of_type (parameters, G_VARIANT_TYPE ("(us)")))
        return;
    g_variant_get (parameters, "(u&s)", &id, &action);
    if (id == notification->id)
        notification_finish (notification, action);
}

static void
on_notification_closed (GDBusConnection *bus,
                        const char      *sender,
                        const char      *path,
                        const char      *interface,
                        const char      *signal,
                        GVariant        *parameters,
                        gpointer         data)
{
    Notification *notification = data;
    guint id;

    if (!g_variant_is_of_type (parameters, G_VARIANT_TYPE ("(uu)")))
        return;
    g_variant_get (parameters, "(uu)", &id, NULL);
    if (id == notification->id)
        notification_finish (notification, NULL);
}

static void
on_notification_shown (GObject *source, GAsyncResult *res, gpointer data)
{
    Notification *notification = data;
    g_autoptr(GError) error = NULL;
    g_autoptr(GVariant) reply = g_dbus_connection_call_finish (G_DBUS_CONNECTION (source), res, &error);

    if (reply == NULL) {
        g_warning ("Couldn't show a notification: %s", error->message);
        notification_finish (notification, NULL);
        return;
    }
    g_variant_get (reply, "(u)", &notification->id);
}

/* `actions`: ids and labels in turn, NULL-terminated. */
static void
show_notification (GDBusConnection   *bus,
                   const char        *title,
                   const char        *body,
                   const char *const *actions,
                   gboolean           stays,
                   NotificationFunc   func,
                   gpointer           data)
{
    Notification *notification = g_new0 (Notification, 1);
    GVariantBuilder hints;
    /* The body is markup. */
    g_autofree char *escaped = g_markup_escape_text (body, -1);

    notification->bus = g_object_ref (bus);
    notification->func = func;
    notification->data = data;
    notification->action_id = g_dbus_connection_signal_subscribe (
        bus, NOTIFICATIONS_NAME, NOTIFICATIONS_NAME, "ActionInvoked", NOTIFICATIONS_PATH, NULL,
        G_DBUS_SIGNAL_FLAGS_NONE, on_notification_action, notification, NULL);
    notification->closed_id = g_dbus_connection_signal_subscribe (
        bus, NOTIFICATIONS_NAME, NOTIFICATIONS_NAME, "NotificationClosed", NOTIFICATIONS_PATH, NULL,
        G_DBUS_SIGNAL_FLAGS_NONE, on_notification_closed, notification, NULL);

    g_variant_builder_init (&hints, G_VARIANT_TYPE_VARDICT);
    g_variant_builder_add (&hints, "{sv}", "desktop-entry", g_variant_new_string ("gnome-bluetooth-panel"));
    g_variant_builder_add (&hints, "{sv}", "urgency", g_variant_new_byte (stays ? 2 : 1));
    g_dbus_connection_call (bus, NOTIFICATIONS_NAME, NOTIFICATIONS_PATH, NOTIFICATIONS_NAME, "Notify",
                            g_variant_new ("(susss^asa{sv}i)", _("Bluetooth"), 0, "bluetooth-active", title, escaped,
                                           actions, &hints, stays ? 0 : -1),
                            G_VARIANT_TYPE ("(u)"), G_DBUS_CALL_FLAGS_NONE, -1, NULL, on_notification_shown,
                            notification);
}

/* ---- a file on its way --------------------------------------------------- */

/* Lives until the file arrived (or didn't), also when the page closes. */
typedef struct {
    GDBusConnection *bus;
    GDBusProxy *transfer;
    CcBluetoothStore *store;
    GDBusMethodInvocation *invocation; /* until it's answered */
    char *name;                        /* what the sender calls the file */
    char *temp_path;                   /* where it's written until it's whole */
} Transfer;

static void
transfer_free (Transfer *transfer)
{
    if (transfer->transfer != NULL)
        g_signal_handlers_disconnect_by_data (transfer->transfer, transfer);
    g_clear_object (&transfer->transfer);
    g_clear_object (&transfer->store);
    g_clear_object (&transfer->bus);
    g_free (transfer->name);
    g_free (transfer->temp_path);
    g_free (transfer);
}

static void
transfer_reject (Transfer *transfer)
{
    if (transfer->temp_path != NULL)
        g_unlink (transfer->temp_path);
    g_dbus_method_invocation_return_dbus_error (g_steal_pointer (&transfer->invocation), ERROR_REJECTED,
                                                "Not Authorized");
    transfer_free (transfer);
}

static void
transfer_accept (Transfer *transfer)
{
    g_dbus_method_invocation_return_value (g_steal_pointer (&transfer->invocation),
                                           g_variant_new ("(s)", transfer->temp_path));
}

/* Where a file name's extension starts: "photo.jpg", "backup.tar.gz". */
static const char *
find_extension (const char *name)
{
    static const char *const compressed[] = { ".gz", ".bz2", ".Z", ".lz", ".xz", ".zst", NULL };
    const char *dot = strrchr (name, '.');

    if (dot == NULL || dot == name)
        return name + strlen (name);
    if (g_strv_contains (compressed, dot) && dot - name > 4 && strncmp (dot - 4, ".tar", 4) == 0)
        return dot - 4;
    return dot;
}

/* Puts the file in Downloads, without taking the place of another. */
static char *
move_to_downloads (Transfer *transfer)
{
    const char *extension = find_extension (transfer->name);
    g_autofree char *base = g_strndup (transfer->name, extension - transfer->name);
    g_autofree char *folder = g_strdup (g_get_user_special_dir (G_USER_DIRECTORY_DOWNLOAD));
    g_autoptr(GFile) source = g_file_new_for_path (transfer->temp_path);

    if (folder == NULL)
        folder = g_build_filename (g_get_home_dir (), "Downloads", NULL);
    g_mkdir_with_parents (folder, 0755);

    for (guint i = 0;; i++) {
        g_autofree char *name = i == 0 ? g_strdup (transfer->name) : g_strdup_printf ("%s(%u)%s", base, i, extension);
        g_autofree char *path = g_build_filename (folder, name, NULL);
        g_autoptr(GFile) destination = g_file_new_for_path (path);
        g_autoptr(GError) error = NULL;

        /* Usually on the same disk, so this takes no time. */
        if (g_file_move (source, destination, G_FILE_COPY_NONE, NULL, NULL, NULL, &error))
            return g_steal_pointer (&path);
        if (!g_error_matches (error, G_IO_ERROR, G_IO_ERROR_EXISTS)) {
            g_warning ("Couldn't move a received file to %s: %s", path, error->message);
            return NULL;
        }
    }
}

static void
on_file_launched (GObject *source, GAsyncResult *res, gpointer data)
{
    g_autoptr(GError) error = NULL;

    if (!gtk_file_launcher_launch_finish (GTK_FILE_LAUNCHER (source), res, &error))
        g_warning ("Couldn't open a received file: %s", error->message);
}

static void
on_folder_opened (GObject *source, GAsyncResult *res, gpointer data)
{
    g_autoptr(GError) error = NULL;

    if (!gtk_file_launcher_open_containing_folder_finish (GTK_FILE_LAUNCHER (source), res, &error))
        g_warning ("Couldn't show a received file: %s", error->message);
}

static void
on_received_action (const char *action, gpointer data)
{
    g_autoptr(GFile) file = data;
    g_autoptr(GtkFileLauncher) launcher = gtk_file_launcher_new (file);

    if (g_strcmp0 (action, "open") == 0)
        gtk_file_launcher_launch (launcher, NULL, NULL, on_file_launched, NULL);
    else if (g_strcmp0 (action, "folder") == 0)
        gtk_file_launcher_open_containing_folder (launcher, NULL, NULL, on_folder_opened, NULL);
}

static void
play_received_sound (void)
{
    static GSoundContext *context;
    g_autoptr(GError) error = NULL;

    if (context == NULL)
        context = gsound_context_new (NULL, &error);
    if (context == NULL) {
        g_warning ("Couldn't play a sound: %s", error->message);
        return;
    }
    gsound_context_play_simple (context, NULL, NULL, GSOUND_ATTR_EVENT_ID, "complete-download",
                                GSOUND_ATTR_EVENT_DESCRIPTION, _("File received"), NULL);
}

static void
announce_file (Transfer *transfer, const char *path)
{
    const char *const actions[] = { "open", _("Open File"), "folder", _("Open Containing Folder"), NULL };
    g_autofree char *type = g_content_type_guess (path, NULL, 0, NULL);
    g_autoptr(GAppInfo) app = g_app_info_get_default_for_type (type, FALSE);
    g_autofree char *name = g_filename_display_basename (path);
    /* Translators: %s is the name of a file */
    g_autofree char *body = g_strdup_printf (_("You received “%s” via Bluetooth"), name);

    show_notification (transfer->bus, _("File Received"), body, app != NULL ? actions : actions + 2, FALSE,
                       on_received_action, g_file_new_for_path (path));
    play_received_sound ();
}

static void
on_transfer_changed (Transfer *transfer, GVariant *changed, GStrv invalidated)
{
    const char *status;

    if (!g_variant_lookup (changed, "Status", "&s", &status))
        return;
    if (g_str_equal (status, "complete")) {
        g_autofree char *path = move_to_downloads (transfer);

        if (path != NULL)
            announce_file (transfer, path);
    } else if (g_str_equal (status, "error")) {
        g_unlink (transfer->temp_path);
    } else {
        return;
    }
    /* While it's still being asked about, the answer frees it. */
    if (transfer->invocation == NULL)
        transfer_free (transfer);
}

/* ---- accepting it -------------------------------------------------------- */

static void
on_ask_action (const char *action, gpointer data)
{
    if (g_strcmp0 (action, "accept") == 0)
        transfer_accept (data);
    else
        transfer_reject (data);
}

/* Whether the device is paired; its name either way. */
static gboolean
find_sender (Transfer *transfer, const char *adapter, const char *address, char **name)
{
    g_autofree char *default_adapter = NULL;
    g_autoptr(GListStore) devices = NULL;

    g_object_get (cc_bluetooth_store_get_client (transfer->store), "default-adapter-address", &default_adapter, NULL);
    if (g_strcmp0 (default_adapter, adapter) != 0)
        return FALSE;

    devices = bluetooth_client_get_devices (cc_bluetooth_store_get_client (transfer->store));
    for (guint i = 0; i < g_list_model_get_n_items (G_LIST_MODEL (devices)); i++) {
        g_autoptr(BluetoothDevice) device = g_list_model_get_item (G_LIST_MODEL (devices), i);
        g_autofree char *device_address = NULL;
        gboolean paired;

        g_object_get (device, "address", &device_address, "paired", &paired, NULL);
        if (g_strcmp0 (device_address, address) == 0) {
            *name = cc_bluetooth_store_get_name (transfer->store, bluetooth_device_get_object_path (device));
            return paired;
        }
    }
    return FALSE;
}

static char *
get_text (GDBusProxy *proxy, const char *property)
{
    g_autoptr(GVariant) value = g_dbus_proxy_get_cached_property (proxy, property);

    return value != NULL ? g_variant_dup_string (value, NULL) : NULL;
}

static void
on_session_ready (GObject *source, GAsyncResult *res, gpointer data)
{
    const char *const actions[] = { "decline", _("Decline"), "accept", _("Accept"), NULL };
    Transfer *transfer = data;
    g_autoptr(GError) error = NULL;
    g_autoptr(GDBusProxy) session = g_dbus_proxy_new_finish (res, &error);
    g_autofree char *address = NULL;
    g_autofree char *adapter = NULL;
    g_autofree char *name = NULL;
    g_autofree char *title = NULL;

    if (session != NULL) {
        address = get_text (session, "Destination");
        adapter = get_text (session, "Source");
    }
    if (address == NULL || adapter == NULL) {
        transfer_reject (transfer);
        return;
    }
    if (find_sender (transfer, adapter, address, &name)) {
        transfer_accept (transfer);
        return;
    }

    /* Translators: %s is a device name like "MyPhone" */
    title = g_strdup_printf (_("Receive a File from %s?"), name != NULL ? name : address);
    show_notification (transfer->bus, title, transfer->name, actions, TRUE, on_ask_action, transfer);
}

static void
on_transfer_ready (GObject *source, GAsyncResult *res, gpointer data)
{
    Transfer *transfer = data;
    g_autoptr(GError) error = NULL;
    g_autofree char *name = NULL;
    g_autofree char *session = NULL;
    g_autofree char *folder = NULL;
    int fd;

    transfer->transfer = g_dbus_proxy_new_finish (res, &error);
    if (transfer->transfer != NULL) {
        name = get_text (transfer->transfer, "Name");
        session = get_text (transfer->transfer, "Session");
    }
    if (session == NULL) {
        transfer_reject (transfer);
        return;
    }

    /* The sender picks the name: never let it pick the folder. */
    transfer->name = g_path_get_basename (name != NULL && *name != '\0' ? name : "file");
    if (g_str_equal (transfer->name, "/") || g_str_equal (transfer->name, ".") || g_str_equal (transfer->name, "..")) {
        g_free (transfer->name);
        transfer->name = g_strdup ("file");
    }

    folder = g_build_filename (g_get_user_cache_dir (), "obexd", NULL);
    g_mkdir_with_parents (folder, 0700);
    transfer->temp_path = g_build_filename (folder, "XXXXXX", NULL);
    fd = g_mkstemp (transfer->temp_path);
    if (fd < 0) {
        g_clear_pointer (&transfer->temp_path, g_free);
        transfer_reject (transfer);
        return;
    }
    close (fd);

    g_signal_connect_swapped (transfer->transfer, "g-properties-changed", G_CALLBACK (on_transfer_changed), transfer);
    g_dbus_proxy_new (transfer->bus, G_DBUS_PROXY_FLAGS_NONE, NULL, OBEX_NAME, session, OBEX_SESSION_INTERFACE, NULL,
                      on_session_ready, transfer);
}

static void
on_method_call (GDBusConnection       *bus,
                const char            *sender,
                const char            *object_path,
                const char            *interface,
                const char            *method,
                GVariant              *parameters,
                GDBusMethodInvocation *invocation,
                gpointer               data)
{
    CcBluetoothObex *self = CC_BLUETOOTH_OBEX (data);
    const char *path;
    Transfer *transfer;

    if (!g_str_equal (method, "AuthorizePush")) {
        g_dbus_method_invocation_return_value (invocation, NULL);
        return;
    }

    g_variant_get (parameters, "(&o)", &path);
    transfer = g_new0 (Transfer, 1);
    transfer->bus = g_object_ref (bus);
    transfer->store = g_object_ref (self->store);
    transfer->invocation = invocation;
    g_dbus_proxy_new (bus, G_DBUS_PROXY_FLAGS_NONE, NULL, OBEX_NAME, path, OBEX_TRANSFER_INTERFACE, NULL,
                      on_transfer_ready, transfer);
}

/* ---- the agent ----------------------------------------------------------- */

static void
call_manager (GDBusConnection *bus, const char *method)
{
    g_dbus_connection_call (bus, OBEX_NAME, OBEX_PATH, OBEX_MANAGER_INTERFACE, method,
                            g_variant_new ("(o)", AGENT_PATH), NULL, G_DBUS_CALL_FLAGS_NO_AUTO_START, -1, NULL, NULL,
                            NULL);
}

static void
on_obexd_appeared (GDBusConnection *bus, const char *name, const char *owner, gpointer data)
{
    call_manager (bus, "RegisterAgent");
}

static void
start (CcBluetoothObex *self)
{
    static const GDBusInterfaceVTable vtable = { .method_call = on_method_call };
    g_autoptr(GDBusNodeInfo) info = NULL;
    g_autoptr(GError) error = NULL;

    if (self->object_id != 0)
        return;
    info = g_dbus_node_info_new_for_xml (AGENT_XML, NULL);
    self->object_id = g_dbus_connection_register_object (self->bus, AGENT_PATH, info->interfaces[0], &vtable, self,
                                                         NULL, &error);
    if (self->object_id == 0) {
        g_warning ("Can't receive files over Bluetooth: %s", error->message);
        return;
    }
    self->watch_id = g_bus_watch_name_on_connection (self->bus, OBEX_NAME, G_BUS_NAME_WATCHER_FLAGS_AUTO_START,
                                                     on_obexd_appeared, NULL, self, NULL);
}

static void
stop (CcBluetoothObex *self)
{
    if (self->object_id == 0)
        return;
    g_clear_handle_id (&self->watch_id, g_bus_unwatch_name);
    call_manager (self->bus, "UnregisterAgent");
    g_dbus_connection_unregister_object (self->bus, self->object_id);
    self->object_id = 0;
}

/* Only the user in front of the computer receives files. */
static void
on_session_manager_changed (CcBluetoothObex *self)
{
    g_autoptr(GVariant) active = g_dbus_proxy_get_cached_property (self->session_manager, "SessionIsActive");

    if (active == NULL || g_variant_get_boolean (active))
        start (self);
    else
        stop (self);
}

static void
on_session_manager_ready (GObject *source, GAsyncResult *res, gpointer data)
{
    g_autoptr(GError) error = NULL;
    GDBusProxy *proxy = g_dbus_proxy_new_for_bus_finish (res, &error);
    CcBluetoothObex *self;

    if (proxy == NULL) {
        if (!g_error_matches (error, G_IO_ERROR, G_IO_ERROR_CANCELLED))
            g_warning ("Can't receive files over Bluetooth: %s", error->message);
        return;
    }
    self = CC_BLUETOOTH_OBEX (data);
    self->session_manager = proxy;
    self->bus = g_object_ref (g_dbus_proxy_get_connection (proxy));
    g_signal_connect_object (proxy, "g-properties-changed", G_CALLBACK (on_session_manager_changed), self,
                             G_CONNECT_SWAPPED);
    on_session_manager_changed (self);
}

static void
cc_bluetooth_obex_dispose (GObject *object)
{
    CcBluetoothObex *self = CC_BLUETOOTH_OBEX (object);

    g_cancellable_cancel (self->cancellable);
    g_clear_object (&self->cancellable);
    stop (self);
    g_clear_object (&self->session_manager);
    g_clear_object (&self->bus);
    g_clear_object (&self->store);

    G_OBJECT_CLASS (cc_bluetooth_obex_parent_class)->dispose (object);
}

static void
cc_bluetooth_obex_class_init (CcBluetoothObexClass *klass)
{
    G_OBJECT_CLASS (klass)->dispose = cc_bluetooth_obex_dispose;
}

static void
cc_bluetooth_obex_init (CcBluetoothObex *self)
{
    self->cancellable = g_cancellable_new ();
}

CcBluetoothObex *
cc_bluetooth_obex_new (CcBluetoothStore *store)
{
    CcBluetoothObex *self = g_object_new (CC_TYPE_BLUETOOTH_OBEX, NULL);

    self->store = g_object_ref (store);
    g_dbus_proxy_new_for_bus (G_BUS_TYPE_SESSION, G_DBUS_PROXY_FLAGS_DO_NOT_AUTO_START, NULL,
                              "org.gnome.SessionManager", "/org/gnome/SessionManager", "org.gnome.SessionManager",
                              self->cancellable, on_session_manager_ready, self);
    return self;
}
