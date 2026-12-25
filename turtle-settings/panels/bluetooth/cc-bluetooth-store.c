/* cc-bluetooth-store.c
 *
 * turtle-shell: see cc-bluetooth-store.h.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-bluetooth-store.h"

#include <glib/gi18n.h>
#include <json-glib/json-glib.h>
#include <math.h>

#include "cc-turtle-rows.h"

#define SCHEMA_ID "org.gnome.shell.turtle.bluetooth"
#define KEY_CUSTOMIZATIONS "device-customizations"
#define KEY_HIDDEN "hidden-devices"
#define KEY_LAST_CONNECTED "device-last-connected"
#define KEY_USE_BUDSLINK "use-budslink"

/* Devices BudsLink may know. */
#define EARBUD_TYPES (BLUETOOTH_TYPE_HEADSET | BLUETOOTH_TYPE_HEADPHONES | BLUETOOTH_TYPE_OTHER_AUDIO)

struct _CcBluetoothStore {
    GObject parent_instance;

    BluetoothClient *client;
    GListModel *devices; /* of BluetoothDevice */
    GPtrArray *watched;  /* the devices followed now */
    GSettings *settings; /* NULL without Turtle Shell's schema */
    JsonObject *customizations; /* address → {name, icon, caseIcon} */
    JsonObject *last_connected; /* address → seconds since 1970 */
    CcBluetoothSound *sound;
    CcBudsLink *budslink;
    GHashTable *busy; /* paths being (dis)connected */
    guint changed_id;
};

G_DEFINE_FINAL_TYPE (CcBluetoothStore, cc_bluetooth_store, G_TYPE_OBJECT)

enum {
    CHANGED,
    ERROR_MESSAGE,
    N_SIGNALS
};

static guint signals[N_SIGNALS];

static void
sync_budslink (CcBluetoothStore *self)
{
    gboolean wanted = FALSE;

    for (guint i = 0; i < self->watched->len && !wanted; i++) {
        gboolean connected;
        guint type;

        g_object_get (g_ptr_array_index (self->watched, i), "connected", &connected, "type", &type, NULL);
        wanted = connected && (type & EARBUD_TYPES) != 0;
    }
    if (cc_turtle_settings_has_key (self->settings, KEY_USE_BUDSLINK)
        && !g_settings_get_boolean (self->settings, KEY_USE_BUDSLINK))
        wanted = FALSE;
    cc_budslink_set_wanted (self->budslink, wanted);
}

static gboolean
emit_changed (gpointer data)
{
    CcBluetoothStore *self = CC_BLUETOOTH_STORE (data);

    self->changed_id = 0;
    sync_budslink (self);
    g_signal_emit (self, signals[CHANGED], 0);
    return G_SOURCE_REMOVE;
}

static void
queue_changed (CcBluetoothStore *self)
{
    if (self->changed_id == 0)
        self->changed_id = g_idle_add (emit_changed, self);
}

/* ---- devices ------------------------------------------------------------- */

/* BlueZ gives devices a signal strength while it finds them, and takes it
 * back when it stops looking. The library doesn't pass it on. */
static gboolean
is_nearby (BluetoothDevice *device)
{
    g_autoptr(GDBusProxy) proxy = NULL;
    g_autoptr(GVariant) rssi = NULL;

    g_object_get (device, "proxy", &proxy, NULL);
    if (proxy != NULL)
        rssi = g_dbus_proxy_get_cached_property (proxy, "RSSI");
    return rssi != NULL;
}

static gboolean
device_is_paired (BluetoothDevice *device)
{
    gboolean paired, trusted;

    g_object_get (device, "paired", &paired, "trusted", &trusted, NULL);
    return paired || trusted;
}

static void
on_proxy_properties_changed (CcBluetoothStore *self, GVariant *changed, GStrv invalidated)
{
    g_autoptr(GVariant) rssi = g_variant_lookup_value (changed, "RSSI", NULL);

    if (rssi != NULL || g_strv_contains ((const char *const *) invalidated, "RSSI"))
        queue_changed (self);
}

static void
watch_proxy (CcBluetoothStore *self, BluetoothDevice *device)
{
    GDBusProxy *old = g_object_get_data (G_OBJECT (device), "turtle-proxy");
    g_autoptr(GDBusProxy) proxy = NULL;

    g_object_get (device, "proxy", &proxy, NULL);
    if (proxy == old)
        return;
    if (old != NULL)
        g_signal_handlers_disconnect_by_func (old, on_proxy_properties_changed, self);
    if (proxy != NULL)
        g_signal_connect_object (proxy, "g-properties-changed", G_CALLBACK (on_proxy_properties_changed), self,
                                 G_CONNECT_SWAPPED);
    g_object_set_data_full (G_OBJECT (device), "turtle-proxy", g_steal_pointer (&proxy), g_object_unref);
}

static void
on_device_notify (CcBluetoothStore *self, GParamSpec *pspec, BluetoothDevice *device)
{
    watch_proxy (self, device);
    queue_changed (self);
}

static void
unwatch_device (CcBluetoothStore *self, BluetoothDevice *device)
{
    GDBusProxy *proxy = g_object_get_data (G_OBJECT (device), "turtle-proxy");

    if (proxy != NULL)
        g_signal_handlers_disconnect_by_func (proxy, on_proxy_properties_changed, self);
    g_object_set_data (G_OBJECT (device), "turtle-proxy", NULL);
    g_signal_handlers_disconnect_by_func (device, on_device_notify, self);
}

static void
on_devices_changed (CcBluetoothStore *self, guint position, guint removed, guint added)
{
    for (guint i = 0; i < removed; i++) {
        unwatch_device (self, g_ptr_array_index (self->watched, position));
        g_ptr_array_remove_index (self->watched, position);
    }
    for (guint i = 0; i < added; i++) {
        BluetoothDevice *device = g_list_model_get_item (self->devices, position + i);

        g_ptr_array_insert (self->watched, position + i, device);
        g_signal_connect_object (device, "notify", G_CALLBACK (on_device_notify), self, G_CONNECT_SWAPPED);
        watch_proxy (self, device);
    }
    queue_changed (self);
}

static BluetoothDevice *
lookup (CcBluetoothStore *self, const char *path)
{
    for (guint i = 0; path != NULL && i < self->watched->len; i++) {
        BluetoothDevice *device = g_ptr_array_index (self->watched, i);

        if (g_strcmp0 (bluetooth_device_get_object_path (device), path) == 0)
            return device;
    }
    return NULL;
}

static char *
get_string (CcBluetoothStore *self, const char *path, const char *property)
{
    BluetoothDevice *device = lookup (self, path);
    char *value = NULL;

    if (device != NULL)
        g_object_get (device, property, &value, NULL);
    return value;
}

static gboolean
get_boolean (CcBluetoothStore *self, const char *path, const char *property)
{
    BluetoothDevice *device = lookup (self, path);
    gboolean value = FALSE;

    if (device != NULL)
        g_object_get (device, property, &value, NULL);
    return value;
}

/* ---- the shell's settings ------------------------------------------------ */

static JsonObject *
load_object (GSettings *settings, const char *key)
{
    g_autofree char *text = NULL;
    g_autoptr(JsonNode) node = NULL;

    if (cc_turtle_settings_has_key (settings, key))
        text = g_settings_get_string (settings, key);
    if (text != NULL)
        node = json_from_string (text, NULL);
    if (node != NULL && JSON_NODE_HOLDS_OBJECT (node))
        return json_node_dup_object (node);
    return json_object_new ();
}

static void
load_settings (CcBluetoothStore *self)
{
    g_clear_pointer (&self->customizations, json_object_unref);
    g_clear_pointer (&self->last_connected, json_object_unref);
    self->customizations = load_object (self->settings, KEY_CUSTOMIZATIONS);
    self->last_connected = load_object (self->settings, KEY_LAST_CONNECTED);
    queue_changed (self);
}

/* What the shell's settings know a device by. */
static char *
get_key (CcBluetoothStore *self, const char *path)
{
    char *address = cc_bluetooth_store_get_address (self, path);

    return address != NULL ? address : g_strdup (path);
}

static gint64
get_last_connected (CcBluetoothStore *self, const char *path)
{
    g_autofree char *key = get_key (self, path);
    JsonNode *node = json_object_get_member (self->last_connected, key);

    return node != NULL && JSON_NODE_HOLDS_VALUE (node) ? json_node_get_int (node) : 0;
}

char *
cc_bluetooth_store_get_custom (CcBluetoothStore *self, const char *path, const char *what)
{
    g_autofree char *key = get_key (self, path);
    JsonNode *entry = json_object_get_member (self->customizations, key);
    JsonNode *value = NULL;
    g_autofree char *text = NULL;

    if (entry != NULL && JSON_NODE_HOLDS_OBJECT (entry))
        value = json_object_get_member (json_node_get_object (entry), what);
    if (value != NULL && JSON_NODE_HOLDS_VALUE (value))
        text = g_strdup (json_node_get_string (value));
    if (text == NULL || *g_strstrip (text) == '\0')
        return NULL;
    return g_steal_pointer (&text);
}

/* ---- actions ------------------------------------------------------------- */

typedef struct {
    CcBluetoothStore *store; /* weak */
    char *path;
    gboolean connect;
} ConnectData;

static void
connect_data_free (ConnectData *data)
{
    g_clear_weak_pointer (&data->store);
    g_free (data->path);
    g_free (data);
}

G_DEFINE_AUTOPTR_CLEANUP_FUNC (ConnectData, connect_data_free)

static void
on_connect_done (GObject *source, GAsyncResult *res, gpointer user_data)
{
    g_autoptr(ConnectData) data = user_data;
    g_autoptr(GError) error = NULL;
    gboolean done = bluetooth_client_connect_service_finish (BLUETOOTH_CLIENT (source), res, &error);
    g_autofree char *name = NULL;
    g_autofree char *message = NULL;

    if (data->store == NULL)
        return;
    g_hash_table_remove (data->store->busy, data->path);
    queue_changed (data->store);
    /* Nothing to say when it's what the user wanted, or it's gone. */
    if (done || !cc_bluetooth_store_has_device (data->store, data->path)
        || cc_bluetooth_store_is_connected (data->store, data->path) == data->connect)
        return;

    g_message ("Bluetooth %s %s: %s", data->connect ? "connect" : "disconnect", data->path, error->message);
    name = cc_bluetooth_store_get_name (data->store, data->path);
    if (data->connect)
        /* Translators: %s is a device name like "MyPhone" */
        message = g_strdup_printf (_("Couldn’t connect to %s"), name);
    else
        /* Translators: %s is a device name like "MyPhone" */
        message = g_strdup_printf (_("Couldn’t disconnect %s"), name);
    g_signal_emit (data->store, signals[ERROR_MESSAGE], 0, message);
}

void
cc_bluetooth_store_set_connected (CcBluetoothStore *self, const char *path, gboolean connected)
{
    ConnectData *data;

    if (!cc_bluetooth_store_has_device (self, path) || cc_bluetooth_store_is_busy (self, path)
        || cc_bluetooth_store_is_connected (self, path) == connected)
        return;
    data = g_new0 (ConnectData, 1);
    g_set_weak_pointer (&data->store, self);
    data->path = g_strdup (path);
    data->connect = connected;
    g_hash_table_add (self->busy, g_strdup (path));
    bluetooth_client_connect_service (self->client, path, connected, NULL, on_connect_done, data);
    queue_changed (self);
}

gboolean
cc_bluetooth_store_is_busy (CcBluetoothStore *self, const char *path)
{
    return path != NULL && g_hash_table_contains (self->busy, path);
}

gboolean
cc_bluetooth_store_get_auto_connect (CcBluetoothStore *self, const char *path)
{
    return get_boolean (self, path, "trusted");
}

static void
on_kept_away (GObject *source, GAsyncResult *res, gpointer data)
{
    g_autoptr(GError) error = NULL;

    if (!bluetooth_client_connect_service_finish (BLUETOOTH_CLIENT (source), res, &error))
        g_debug ("Keeping a Bluetooth device away: %s", error->message);
}

void
cc_bluetooth_store_set_auto_connect (CcBluetoothStore *self, const char *path, gboolean auto_connect)
{
    if (!cc_bluetooth_store_has_device (self, path)
        || cc_bluetooth_store_get_auto_connect (self, path) == auto_connect)
        return;
    bluetooth_client_set_trusted (self->client, path, auto_connect);
    /* The computer itself looks out for Bluetooth Low Energy devices, and
     * stops only when an untrusted one is disconnected, even if it already
     * is (org.bluez.Device1's Disconnect). The shell does the same at login
     * (js/ui/status/bluetooth.js), as BlueZ forgets it when it restarts. */
    if (!auto_connect && !cc_bluetooth_store_is_connected (self, path) && !cc_bluetooth_store_is_busy (self, path))
        bluetooth_client_connect_service (self->client, path, FALSE, NULL, on_kept_away, NULL);
}

gboolean
cc_bluetooth_store_can_hide (CcBluetoothStore *self)
{
    return cc_turtle_settings_has_key (self->settings, KEY_HIDDEN);
}

gboolean
cc_bluetooth_store_is_hidden (CcBluetoothStore *self, const char *path)
{
    g_autofree char *key = get_key (self, path);
    g_auto(GStrv) hidden = NULL;

    if (!cc_bluetooth_store_can_hide (self) || key == NULL)
        return FALSE;
    hidden = g_settings_get_strv (self->settings, KEY_HIDDEN);
    return g_strv_contains ((const char *const *) hidden, key);
}

void
cc_bluetooth_store_set_hidden (CcBluetoothStore *self, const char *path, gboolean hidden)
{
    g_autofree char *key = get_key (self, path);
    g_autoptr(GStrvBuilder) builder = g_strv_builder_new ();
    g_auto(GStrv) before = NULL;
    g_auto(GStrv) after = NULL;

    if (!cc_bluetooth_store_can_hide (self) || key == NULL || cc_bluetooth_store_is_hidden (self, path) == hidden)
        return;
    before = g_settings_get_strv (self->settings, KEY_HIDDEN);
    for (guint i = 0; before[i] != NULL; i++) {
        if (g_strcmp0 (before[i], key) != 0)
            g_strv_builder_add (builder, before[i]);
    }
    if (hidden)
        g_strv_builder_add (builder, key);
    after = g_strv_builder_end (builder);
    g_settings_set_strv (self->settings, KEY_HIDDEN, (const char *const *) after);
}

static void
on_device_removed (GObject *source, GAsyncResult *res, gpointer data)
{
    g_autoptr(CcBluetoothStore) self = CC_BLUETOOTH_STORE (data);
    g_autoptr(GError) error = NULL;
    g_autoptr(GVariant) result = g_dbus_connection_call_finish (G_DBUS_CONNECTION (source), res, &error);

    if (result != NULL)
        return;
    g_warning ("Failed to remove a Bluetooth device: %s", error->message);
    g_signal_emit (self, signals[ERROR_MESSAGE], 0, _("Couldn’t remove the device"));
}

void
cc_bluetooth_store_remove_device (CcBluetoothStore *self, const char *path)
{
    BluetoothDevice *device = lookup (self, path);
    g_autoptr(GDBusProxy) proxy = NULL;
    g_autofree char *adapter = NULL;

    if (device == NULL)
        return;
    g_object_get (device, "proxy", &proxy, NULL);
    g_object_get (self->client, "default-adapter", &adapter, NULL);
    if (proxy == NULL || adapter == NULL)
        return;
    /* Paired again, it shows again. */
    cc_bluetooth_store_set_hidden (self, path, FALSE);
    g_dbus_connection_call (g_dbus_proxy_get_connection (proxy), "org.bluez", adapter, "org.bluez.Adapter1",
                            "RemoveDevice", g_variant_new ("(o)", path), NULL, G_DBUS_CALL_FLAGS_NONE, -1, NULL,
                            on_device_removed, g_object_ref (self));
}

/* ---- API ----------------------------------------------------------------- */

static void
cc_bluetooth_store_dispose (GObject *object)
{
    CcBluetoothStore *self = CC_BLUETOOTH_STORE (object);

    g_clear_handle_id (&self->changed_id, g_source_remove);
    for (guint i = 0; self->watched != NULL && i < self->watched->len; i++)
        unwatch_device (self, g_ptr_array_index (self->watched, i));
    g_clear_pointer (&self->watched, g_ptr_array_unref);
    g_clear_object (&self->devices);
    g_clear_object (&self->sound);
    g_clear_object (&self->budslink);
    g_clear_object (&self->settings);
    g_clear_pointer (&self->customizations, json_object_unref);
    g_clear_pointer (&self->last_connected, json_object_unref);
    g_clear_pointer (&self->busy, g_hash_table_unref);
    g_clear_object (&self->client);

    G_OBJECT_CLASS (cc_bluetooth_store_parent_class)->dispose (object);
}

static void
cc_bluetooth_store_class_init (CcBluetoothStoreClass *klass)
{
    G_OBJECT_CLASS (klass)->dispose = cc_bluetooth_store_dispose;

    signals[CHANGED] = g_signal_new ("changed", G_TYPE_FROM_CLASS (klass), G_SIGNAL_RUN_LAST, 0, NULL, NULL, NULL,
                                     G_TYPE_NONE, 0);
    signals[ERROR_MESSAGE] = g_signal_new ("error", G_TYPE_FROM_CLASS (klass), G_SIGNAL_RUN_LAST, 0, NULL, NULL, NULL,
                                           G_TYPE_NONE, 1, G_TYPE_STRING);
}

static void
cc_bluetooth_store_init (CcBluetoothStore *self)
{
    self->watched = g_ptr_array_new_with_free_func (g_object_unref);
    self->busy = g_hash_table_new_full (g_str_hash, g_str_equal, g_free, NULL);

    self->settings = cc_turtle_settings_new_if_installed (SCHEMA_ID);
    if (self->settings != NULL)
        g_signal_connect_object (self->settings, "changed", G_CALLBACK (load_settings), self, G_CONNECT_SWAPPED);
    load_settings (self);

    self->sound = cc_bluetooth_sound_new ();
    g_signal_connect_object (self->sound, "changed", G_CALLBACK (queue_changed), self, G_CONNECT_SWAPPED);
    self->budslink = cc_budslink_new ();
    g_signal_connect_object (self->budslink, "changed", G_CALLBACK (queue_changed), self, G_CONNECT_SWAPPED);

    self->client = bluetooth_client_new ();
    g_signal_connect_object (self->client, "notify", G_CALLBACK (queue_changed), self, G_CONNECT_SWAPPED);
    self->devices = G_LIST_MODEL (bluetooth_client_get_devices (self->client));
    g_signal_connect_object (self->devices, "items-changed", G_CALLBACK (on_devices_changed), self, G_CONNECT_SWAPPED);
    on_devices_changed (self, 0, 0, g_list_model_get_n_items (self->devices));
}

CcBluetoothStore *
cc_bluetooth_store_new (void)
{
    return g_object_new (CC_TYPE_BLUETOOTH_STORE, NULL);
}

BluetoothClient *
cc_bluetooth_store_get_client (CcBluetoothStore *self)
{
    return self->client;
}

CcBluetoothSound *
cc_bluetooth_store_get_sound (CcBluetoothStore *self)
{
    return self->sound;
}

CcBudsLink *
cc_bluetooth_store_get_budslink (CcBluetoothStore *self)
{
    return self->budslink;
}

gboolean
cc_bluetooth_store_get_powered (CcBluetoothStore *self)
{
    gboolean powered;

    g_object_get (self->client, "default-adapter-powered", &powered, NULL);
    return powered;
}

typedef struct {
    const char *path;
    gboolean connected;
    gint64 last;
    char *sort_name;
} SortEntry;

static void
sort_entry_free (SortEntry *entry)
{
    g_free (entry->sort_name);
    g_free (entry);
}

static int
compare_entries (gconstpointer a, gconstpointer b)
{
    const SortEntry *first = *(const SortEntry **) a;
    const SortEntry *second = *(const SortEntry **) b;

    if (first->connected != second->connected)
        return second->connected - first->connected;
    if (first->last != second->last)
        return first->last > second->last ? -1 : 1;
    return g_strcmp0 (first->sort_name, second->sort_name);
}

GStrv
cc_bluetooth_store_list_paired (CcBluetoothStore *self)
{
    g_autoptr(GPtrArray) entries = g_ptr_array_new_with_free_func ((GDestroyNotify) sort_entry_free);
    g_autoptr(GStrvBuilder) paths = g_strv_builder_new ();

    for (guint i = 0; i < self->watched->len; i++) {
        BluetoothDevice *device = g_ptr_array_index (self->watched, i);
        g_autofree char *name = NULL;
        SortEntry *entry;

        if (!device_is_paired (device))
            continue;
        entry = g_new0 (SortEntry, 1);
        entry->path = bluetooth_device_get_object_path (device);
        g_object_get (device, "connected", &entry->connected, NULL);
        entry->last = get_last_connected (self, entry->path);
        name = cc_bluetooth_store_get_name (self, entry->path);
        entry->sort_name = g_utf8_collate_key (name, -1);
        g_ptr_array_add (entries, entry);
    }
    g_ptr_array_sort (entries, compare_entries);
    for (guint i = 0; i < entries->len; i++)
        g_strv_builder_add (paths, ((SortEntry *) g_ptr_array_index (entries, i))->path);
    return g_strv_builder_end (paths);
}

GStrv
cc_bluetooth_store_list_nearby (CcBluetoothStore *self)
{
    g_autoptr(GStrvBuilder) paths = g_strv_builder_new ();

    for (guint i = 0; i < self->watched->len; i++) {
        BluetoothDevice *device = g_ptr_array_index (self->watched, i);
        g_autofree char *name = NULL;

        /* Devices without a name are other people's trackers and the like. */
        g_object_get (device, "name", &name, NULL);
        if (name != NULL && !device_is_paired (device) && is_nearby (device))
            g_strv_builder_add (paths, bluetooth_device_get_object_path (device));
    }
    return g_strv_builder_end (paths);
}

gboolean
cc_bluetooth_store_has_device (CcBluetoothStore *self, const char *path)
{
    return lookup (self, path) != NULL;
}

BluetoothDevice *
cc_bluetooth_store_dup_device (CcBluetoothStore *self, const char *path)
{
    BluetoothDevice *device = lookup (self, path);

    return device != NULL ? g_object_ref (device) : NULL;
}

gboolean
cc_bluetooth_store_is_paired (CcBluetoothStore *self, const char *path)
{
    BluetoothDevice *device = lookup (self, path);

    return device != NULL && device_is_paired (device);
}

gboolean
cc_bluetooth_store_is_connected (CcBluetoothStore *self, const char *path)
{
    return get_boolean (self, path, "connected");
}

gboolean
cc_bluetooth_store_is_connectable (CcBluetoothStore *self, const char *path)
{
    return get_boolean (self, path, "connectable");
}

char *
cc_bluetooth_store_get_address (CcBluetoothStore *self, const char *path)
{
    return get_string (self, path, "address");
}

guint
cc_bluetooth_store_get_device_type (CcBluetoothStore *self, const char *path)
{
    BluetoothDevice *device = lookup (self, path);
    guint type = BLUETOOTH_TYPE_ANY;

    if (device != NULL)
        g_object_get (device, "type", &type, NULL);
    return type;
}

GStrv
cc_bluetooth_store_get_uuids (CcBluetoothStore *self, const char *path)
{
    BluetoothDevice *device = lookup (self, path);
    GStrv uuids = NULL;

    if (device != NULL)
        g_object_get (device, "uuids", &uuids, NULL);
    return uuids;
}

char *
cc_bluetooth_store_get_original_name (CcBluetoothStore *self, const char *path)
{
    static const char *const properties[] = { "alias", "name", "address" };

    for (guint i = 0; i < G_N_ELEMENTS (properties); i++) {
        g_autofree char *name = get_string (self, path, properties[i]);

        if (name != NULL && *name != '\0')
            return g_steal_pointer (&name);
    }
    return g_strdup (_("Unknown Device"));
}

char *
cc_bluetooth_store_get_name (CcBluetoothStore *self, const char *path)
{
    char *name = cc_bluetooth_store_get_custom (self, path, CC_BLUETOOTH_CUSTOM_NAME);

    return name != NULL ? name : cc_bluetooth_store_get_original_name (self, path);
}

char *
cc_bluetooth_store_get_icon (CcBluetoothStore *self, const char *path)
{
    g_autofree char *icon = cc_bluetooth_store_get_custom (self, path, CC_BLUETOOTH_CUSTOM_ICON);

    if (icon == NULL && cc_bluetooth_store_is_connected (self, path))
        icon = cc_budslink_get_icon (self->budslink, path);
    if (icon == NULL)
        icon = get_string (self, path, "icon");
    if (icon == NULL || *icon == '\0')
        return g_strdup ("bluetooth-active-symbolic");
    return g_str_has_suffix (icon, "-symbolic") ? g_steal_pointer (&icon) : g_strconcat (icon, "-symbolic", NULL);
}

gboolean
cc_bluetooth_store_can_customize (CcBluetoothStore *self)
{
    return cc_turtle_settings_has_key (self->settings, KEY_CUSTOMIZATIONS);
}

void
cc_bluetooth_store_set_custom (CcBluetoothStore *self, const char *path, const char *what, const char *value)
{
    g_autofree char *key = get_key (self, path);
    g_autoptr(JsonNode) root = json_node_new (JSON_NODE_OBJECT);
    g_autofree char *text = NULL;
    JsonNode *node;
    JsonObject *entry;

    if (!cc_bluetooth_store_can_customize (self) || key == NULL)
        return;
    node = json_object_get_member (self->customizations, key);
    if (node == NULL || !JSON_NODE_HOLDS_OBJECT (node))
        json_object_set_object_member (self->customizations, key, json_object_new ());
    entry = json_object_get_object_member (self->customizations, key);
    if (value != NULL)
        json_object_set_string_member (entry, what, value);
    else if (json_object_has_member (entry, what))
        json_object_remove_member (entry, what);
    if (json_object_get_size (entry) == 0)
        json_object_remove_member (self->customizations, key);

    json_node_set_object (root, self->customizations);
    text = json_to_string (root, FALSE);
    g_settings_set_string (self->settings, KEY_CUSTOMIZATIONS, text);
    queue_changed (self);
}

static int
compare_batteries (gconstpointer a, gconstpointer b)
{
    return (int) (*(CcBtBattery **) a)->kind - (int) (*(CcBtBattery **) b)->kind;
}

/* The icons the user gave the device, for BudsLink's batteries too. As in the
 * shell's store.js. */
static void
customize_batteries (CcBluetoothStore *self, const char *path, GPtrArray *batteries)
{
    g_autofree char *icon = cc_bluetooth_store_get_custom (self, path, CC_BLUETOOTH_CUSTOM_ICON);
    g_autofree char *case_icon = cc_bluetooth_store_get_custom (self, path, CC_BLUETOOTH_CUSTOM_CASE_ICON);
    g_autofree char *pair = NULL;

    /* Every kind of earbuds has a left and a right one, but a neckband. */
    if (icon != NULL && g_str_has_prefix (icon, "bbm-earbuds") && g_str_has_suffix (icon, "-symbolic")
        && strstr (icon, "neckband") == NULL)
        pair = g_strndup (icon, strlen (icon) - strlen ("-symbolic"));

    for (guint i = 0; i < batteries->len; i++) {
        CcBtBattery *battery = g_ptr_array_index (batteries, i);
        char *custom = NULL;

        if (battery->kind == CC_BT_BATTERY_CASE)
            custom = g_strdup (case_icon);
        else if (battery->kind == CC_BT_BATTERY_SINGLE)
            custom = g_strdup (icon);
        else if (pair != NULL)
            custom = g_strconcat (pair, battery->kind == CC_BT_BATTERY_LEFT ? "-left" : "-right", "-symbolic", NULL);
        if (custom != NULL) {
            g_free (battery->icon);
            battery->icon = custom;
        }
    }
}

GPtrArray *
cc_bluetooth_store_get_batteries (CcBluetoothStore *self, const char *path)
{
    BluetoothDevice *device = lookup (self, path);
    GPtrArray *batteries = cc_budslink_get_batteries (self->budslink, path);
    gboolean connected = FALSE;
    int type = 0;
    double percentage = 0;

    if (device != NULL)
        g_object_get (device, "connected", &connected, "battery-type", &type, "battery-percentage", &percentage, NULL);
    if (!connected) {
        g_ptr_array_set_size (batteries, 0);
    } else if (batteries->len > 0) {
        g_ptr_array_sort (batteries, compare_batteries);
        customize_batteries (self, path, batteries);
    } else if (type == BLUETOOTH_BATTERY_TYPE_PERCENTAGE && percentage > 0) {
        g_autofree char *icon = cc_bluetooth_store_get_icon (self, path);

        g_ptr_array_add (batteries, cc_bt_battery_new (CC_BT_BATTERY_SINGLE, icon, (int) round (percentage), FALSE));
    }
    return batteries;
}

char *
cc_bluetooth_store_get_battery_text (CcBluetoothStore *self, const char *path, gboolean *low)
{
    g_autoptr(GPtrArray) batteries = cc_bluetooth_store_get_batteries (self, path);
    g_autoptr(GString) text = g_string_new (NULL);

    if (low != NULL)
        *low = FALSE;
    for (guint i = 0; i < batteries->len; i++) {
        CcBtBattery *battery = g_ptr_array_index (batteries, i);

        /* What's worn, not the case. */
        if (battery->kind == CC_BT_BATTERY_CASE)
            continue;
        if (text->len > 0)
            g_string_append (text, " · ");
        if (battery->kind == CC_BT_BATTERY_LEFT)
            /* Translators: the left earbud's battery, e.g. "L 80%" */
            g_string_append_printf (text, _("L %d%%"), battery->level);
        else if (battery->kind == CC_BT_BATTERY_RIGHT)
            /* Translators: the right earbud's battery, e.g. "R 80%" */
            g_string_append_printf (text, _("R %d%%"), battery->level);
        else
            /* Translators: a battery level, e.g. "80%" */
            g_string_append_printf (text, _("%d%%"), battery->level);
        if (low != NULL && battery->level <= CC_BLUETOOTH_LOW_LEVEL)
            *low = TRUE;
    }
    return text->len > 0 ? g_strdup (text->str) : NULL;
}
