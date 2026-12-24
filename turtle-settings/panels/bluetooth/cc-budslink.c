/* cc-budslink.c
 *
 * turtle-shell: see cc-budslink.h.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-budslink.h"

#include <gio/gdesktopappinfo.h>
#include <json-glib/json-glib.h>
#include <string.h>

#define BUS_NAME CC_BUDSLINK_APP_ID
#define OBJECT_PATH "/io/github/maniacx/BudsLink"
#define DEVICES_PREFIX OBJECT_PATH "/Devices/"
#define BLUEZ_PREFIX "/org/bluez/"
#define MANAGER_IFACE "io.github.maniacx.BudsLink.DeviceManager"
#define DEVICE_IFACE "io.github.maniacx.BudsLink.Device"
/* The version of the service's API this client understands. */
#define SUPPORTED_VERSION "0.0.1"
#define CLIENT_ID "org.gnome.Settings.Turtle"
/* The service lets a client go after 135 s without a word from it. */
#define HEARTBEAT_SECONDS 120

typedef struct {
    GDBusProxy *proxy;
    JsonObject *config;
    JsonObject *state;
} Device;

struct _CcBudsLink {
    GObject parent_instance;

    GDBusConnection *connection;
    GCancellable *cancellable; /* of the running service */
    GDBusProxy *manager;
    GHashTable *devices; /* BlueZ path → Device */
    GAppInfoMonitor *app_info_monitor;
    guint watch_id;
    guint heartbeat_id;
    gboolean wanted;
};

G_DEFINE_FINAL_TYPE (CcBudsLink, cc_budslink, G_TYPE_OBJECT)

enum {
    CHANGED,
    N_SIGNALS
};

static guint signals[N_SIGNALS];

/* ---- values -------------------------------------------------------------- */

CcBtBattery *
cc_bt_battery_new (CcBtBatteryKind kind, const char *icon, int level, gboolean charging)
{
    CcBtBattery *battery = g_new0 (CcBtBattery, 1);

    battery->kind = kind;
    battery->icon = g_strdup (icon);
    battery->level = CLAMP (level, 0, 100);
    battery->charging = charging;
    return battery;
}

void
cc_bt_battery_free (CcBtBattery *battery)
{
    g_free (battery->icon);
    g_free (battery);
}

static void
choice_free (CcBudsLinkChoice *choice)
{
    g_free (choice->name);
    g_free (choice->icon);
    g_free (choice);
}

static void
toggle_free (CcBudsLinkToggle *toggle)
{
    g_free (toggle->title);
    g_ptr_array_unref (toggle->choices);
    g_free (toggle);
}

void
cc_budslink_box_free (CcBudsLinkBox *box)
{
    g_free (box->title);
    g_clear_pointer (&box->choices, g_ptr_array_unref);
    g_free (box);
}

static void
device_free (Device *device)
{
    g_object_unref (device->proxy);
    json_object_unref (device->config);
    json_object_unref (device->state);
    g_free (device);
}

/* The app is another project's: nothing in its JSON is taken for granted. */

/* The member called `pattern`, where "#" stands for `n`. */
static JsonNode *
get_value (JsonObject *object, JsonNodeType type, const char *pattern, int n)
{
    g_autofree char *number = g_strdup_printf ("%d", n);
    g_autoptr(GString) key = g_string_new (pattern);
    JsonNode *node;

    g_string_replace (key, "#", number, 0);
    node = json_object_get_member (object, key->str);
    return node != NULL && json_node_get_node_type (node) == type ? node : NULL;
}

static const char *
get_text (JsonObject *object, const char *pattern, int n)
{
    JsonNode *node = get_value (object, JSON_NODE_VALUE, pattern, n);

    return node != NULL ? json_node_get_string (node) : NULL;
}

/* A number or a boolean. */
static int
get_number (JsonObject *object, const char *pattern, int n)
{
    JsonNode *node = get_value (object, JSON_NODE_VALUE, pattern, n);

    if (node == NULL)
        return 0;
    if (json_node_get_value_type (node) == G_TYPE_BOOLEAN)
        return json_node_get_boolean (node);
    return (int) CLAMP (json_node_get_double (node), G_MININT, G_MAXINT);
}

/* Up to `max` texts. */
static GPtrArray *
get_choices (JsonObject *object, const char *pattern, int n, guint max)
{
    GPtrArray *choices = g_ptr_array_new_with_free_func ((GDestroyNotify) choice_free);
    JsonNode *node = get_value (object, JSON_NODE_ARRAY, pattern, n);
    JsonArray *array = node != NULL ? json_node_get_array (node) : NULL;

    for (guint i = 0; array != NULL && i < MIN (json_array_get_length (array), max); i++) {
        JsonNode *element = json_array_get_element (array, i);
        CcBudsLinkChoice *choice;

        if (!JSON_NODE_HOLDS_VALUE (element) || json_node_get_string (element) == NULL)
            continue;
        choice = g_new0 (CcBudsLinkChoice, 1);
        choice->index = i + 1;
        choice->name = g_strdup (json_node_get_string (element));
        g_ptr_array_add (choices, choice);
    }
    return choices;
}

/* "earbuds-left" is Turtle's bbm-earbuds-left-symbolic. */
static char *
icon_name_of (const char *name)
{
    if (name == NULL || *name == '\0')
        return NULL;
    return g_str_has_suffix (name, "-symbolic") ? g_strdup (name) : g_strdup_printf ("bbm-%s-symbolic", name);
}

/* Which part a battery is, from its icon. */
static CcBtBatteryKind
battery_kind_of (const char *icon)
{
    if (g_str_equal (icon, "left") || g_str_has_suffix (icon, "-left") || g_str_has_suffix (icon, "-l"))
        return CC_BT_BATTERY_LEFT;
    if (g_str_equal (icon, "right") || g_str_has_suffix (icon, "-right") || g_str_has_suffix (icon, "-r"))
        return CC_BT_BATTERY_RIGHT;
    if (g_str_has_prefix (icon, "case"))
        return CC_BT_BATTERY_CASE;
    return CC_BT_BATTERY_SINGLE;
}

/* ---- devices ------------------------------------------------------------- */

static JsonObject *
load_json (GDBusProxy *proxy, const char *property)
{
    g_autoptr(GVariant) value = g_dbus_proxy_get_cached_property (proxy, property);
    g_autoptr(JsonNode) node = NULL;

    if (value != NULL && g_variant_is_of_type (value, G_VARIANT_TYPE_STRING))
        node = json_from_string (g_variant_get_string (value, NULL), NULL);
    if (node != NULL && JSON_NODE_HOLDS_OBJECT (node))
        return json_node_dup_object (node);
    return json_object_new ();
}

static void
device_load (Device *device)
{
    g_clear_pointer (&device->config, json_object_unref);
    g_clear_pointer (&device->state, json_object_unref);
    device->config = load_json (device->proxy, "Config");
    device->state = load_json (device->proxy, "State");
}

static Device *
lookup (CcBudsLink *self, const char *path)
{
    return path != NULL ? g_hash_table_lookup (self->devices, path) : NULL;
}

static char *
bluez_path_of (const char *path)
{
    if (!g_str_has_prefix (path, DEVICES_PREFIX))
        return NULL;
    return g_strconcat (BLUEZ_PREFIX, path + strlen (DEVICES_PREFIX), NULL);
}

static void
on_device_properties_changed (CcBudsLink *self, GVariant *changed, GStrv invalidated, GDBusProxy *proxy)
{
    g_autofree char *path = bluez_path_of (g_dbus_proxy_get_object_path (proxy));
    Device *device = lookup (self, path);

    if (device == NULL || device->proxy != proxy)
        return;
    device_load (device);
    g_signal_emit (self, signals[CHANGED], 0);
}

static void
on_device_proxy_ready (GObject *source, GAsyncResult *res, gpointer data)
{
    g_autoptr(GError) error = NULL;
    GDBusProxy *proxy = g_dbus_proxy_new_finish (res, &error);
    CcBudsLink *self;
    Device *device;

    if (proxy == NULL) {
        if (!g_error_matches (error, G_IO_ERROR, G_IO_ERROR_CANCELLED))
            g_message ("BudsLink device: %s", error->message);
        return;
    }

    self = CC_BUDSLINK (data);
    device = g_new0 (Device, 1);
    device->proxy = proxy;
    device_load (device);
    g_signal_connect_object (proxy, "g-properties-changed", G_CALLBACK (on_device_properties_changed), self,
                             G_CONNECT_SWAPPED);
    g_hash_table_replace (self->devices, bluez_path_of (g_dbus_proxy_get_object_path (proxy)), device);
    g_signal_emit (self, signals[CHANGED], 0);
}

static void
add_device (CcBudsLink *self, const char *path)
{
    g_autofree char *bluez_path = bluez_path_of (path);

    if (bluez_path == NULL || lookup (self, bluez_path) != NULL)
        return;
    g_dbus_proxy_new (self->connection, G_DBUS_PROXY_FLAGS_DO_NOT_AUTO_START, NULL, BUS_NAME, path, DEVICE_IFACE,
                      self->cancellable, on_device_proxy_ready, self);
}

static void
on_manager_signal (CcBudsLink *self, const char *sender, const char *signal, GVariant *parameters)
{
    const char *path;

    if (!g_variant_is_of_type (parameters, G_VARIANT_TYPE ("(o)")))
        return;
    g_variant_get (parameters, "(&o)", &path);
    if (g_str_equal (signal, "DeviceAdded")) {
        add_device (self, path);
    } else if (g_str_equal (signal, "DeviceRemoved")) {
        g_autofree char *bluez_path = bluez_path_of (path);

        if (bluez_path != NULL && g_hash_table_remove (self->devices, bluez_path))
            g_signal_emit (self, signals[CHANGED], 0);
    }
}

/* ---- the service --------------------------------------------------------- */

static void
on_manager_called (GObject *source, GAsyncResult *res, gpointer data)
{
    g_autofree char *method = data;
    g_autoptr(GError) error = NULL;
    g_autoptr(GVariant) result = g_dbus_connection_call_finish (G_DBUS_CONNECTION (source), res, &error);

    if (result == NULL && !g_error_matches (error, G_DBUS_ERROR, G_DBUS_ERROR_SERVICE_UNKNOWN)
        && !g_error_matches (error, G_DBUS_ERROR, G_DBUS_ERROR_NAME_HAS_NO_OWNER))
        g_message ("BudsLink %s: %s", method, error->message);
}

static void
call_manager (CcBudsLink *self, const char *method, GDBusCallFlags flags)
{
    g_dbus_connection_call (self->connection, BUS_NAME, OBJECT_PATH, MANAGER_IFACE, method,
                            g_variant_new ("(s)", CLIENT_ID), NULL, flags, -1, NULL, on_manager_called,
                            g_strdup (method));
}

/* Starts the service when it isn't running. */
static gboolean
hold (gpointer data)
{
    call_manager (CC_BUDSLINK (data), "HoldService", G_DBUS_CALL_FLAGS_NONE);
    return G_SOURCE_CONTINUE;
}

static void
sync_hold (CcBudsLink *self)
{
    gboolean wanted = self->connection != NULL && self->wanted && cc_budslink_is_installed ();

    if (wanted == (self->heartbeat_id != 0))
        return;
    if (wanted) {
        hold (self);
        self->heartbeat_id = g_timeout_add_seconds (HEARTBEAT_SECONDS, hold, self);
    } else {
        g_clear_handle_id (&self->heartbeat_id, g_source_remove);
        call_manager (self, "ReleaseService", G_DBUS_CALL_FLAGS_NO_AUTO_START);
    }
}

static void
on_devices_listed (GObject *source, GAsyncResult *res, gpointer data)
{
    g_autoptr(GError) error = NULL;
    g_autoptr(GVariant) result = g_dbus_proxy_call_finish (G_DBUS_PROXY (source), res, &error);
    g_autoptr(GVariantIter) iter = NULL;
    const char *path;

    if (result == NULL) {
        if (!g_error_matches (error, G_IO_ERROR, G_IO_ERROR_CANCELLED))
            g_message ("BudsLink ListDevices: %s", error->message);
        return;
    }
    if (g_variant_is_of_type (result, G_VARIANT_TYPE ("(ao)")))
        g_variant_get (result, "(ao)", &iter);
    while (iter != NULL && g_variant_iter_next (iter, "&o", &path))
        add_device (CC_BUDSLINK (data), path);
}

static void
on_version_ready (GObject *source, GAsyncResult *res, gpointer data)
{
    GDBusProxy *manager = G_DBUS_PROXY (source);
    g_autoptr(GError) error = NULL;
    g_autoptr(GVariant) result = g_dbus_proxy_call_finish (manager, res, &error);
    const char *version = NULL;
    CcBudsLink *self;

    if (result == NULL) {
        if (!g_error_matches (error, G_IO_ERROR, G_IO_ERROR_CANCELLED))
            g_message ("BudsLink ServiceVersion: %s", error->message);
        return;
    }
    self = CC_BUDSLINK (data);
    if (g_variant_is_of_type (result, G_VARIANT_TYPE ("(s)")))
        g_variant_get (result, "(&s)", &version);
    if (g_strcmp0 (version, SUPPORTED_VERSION) != 0) {
        g_message ("BudsLink service version %s isn't supported", version);
        return;
    }

    g_signal_connect_object (manager, "g-signal", G_CALLBACK (on_manager_signal), self, G_CONNECT_SWAPPED);
    g_dbus_proxy_call (manager, "ListDevices", NULL, G_DBUS_CALL_FLAGS_NONE, -1, self->cancellable, on_devices_listed,
                       self);
    /* Someone else may have (re)started it: hold it if it's wanted. */
    if (self->heartbeat_id != 0)
        hold (self);
}

static void
on_manager_ready (GObject *source, GAsyncResult *res, gpointer data)
{
    g_autoptr(GError) error = NULL;
    GDBusProxy *manager = g_dbus_proxy_new_finish (res, &error);
    CcBudsLink *self;

    if (manager == NULL) {
        if (!g_error_matches (error, G_IO_ERROR, G_IO_ERROR_CANCELLED))
            g_message ("BudsLink: %s", error->message);
        return;
    }
    self = CC_BUDSLINK (data);
    g_set_object (&self->manager, manager);
    g_object_unref (manager);
    g_dbus_proxy_call (self->manager, "ServiceVersion", NULL, G_DBUS_CALL_FLAGS_NONE, -1, self->cancellable,
                       on_version_ready, self);
}

static void
forget_service (CcBudsLink *self)
{
    g_cancellable_cancel (self->cancellable);
    g_clear_object (&self->cancellable);
    g_clear_object (&self->manager);
    g_hash_table_remove_all (self->devices);
}

static void
on_service_appeared (GDBusConnection *connection, const char *name, const char *owner, gpointer data)
{
    CcBudsLink *self = CC_BUDSLINK (data);

    forget_service (self);
    self->cancellable = g_cancellable_new ();
    g_dbus_proxy_new (connection, G_DBUS_PROXY_FLAGS_DO_NOT_LOAD_PROPERTIES | G_DBUS_PROXY_FLAGS_DO_NOT_AUTO_START,
                      NULL, BUS_NAME, OBJECT_PATH, MANAGER_IFACE, self->cancellable, on_manager_ready, self);
}

static void
on_service_vanished (GDBusConnection *connection, const char *name, gpointer data)
{
    CcBudsLink *self = CC_BUDSLINK (data);
    gboolean had_devices = g_hash_table_size (self->devices) > 0;

    forget_service (self);
    if (had_devices)
        g_signal_emit (self, signals[CHANGED], 0);
}

/* ---- API ----------------------------------------------------------------- */

static void
on_app_info_changed (CcBudsLink *self)
{
    sync_hold (self);
    g_signal_emit (self, signals[CHANGED], 0);
}

static void
cc_budslink_dispose (GObject *object)
{
    CcBudsLink *self = CC_BUDSLINK (object);

    self->wanted = FALSE;
    if (self->connection != NULL)
        sync_hold (self);
    g_clear_handle_id (&self->watch_id, g_bus_unwatch_name);
    if (self->devices != NULL)
        forget_service (self);
    g_clear_pointer (&self->devices, g_hash_table_unref);
    g_clear_object (&self->app_info_monitor);
    g_clear_object (&self->connection);

    G_OBJECT_CLASS (cc_budslink_parent_class)->dispose (object);
}

static void
cc_budslink_class_init (CcBudsLinkClass *klass)
{
    G_OBJECT_CLASS (klass)->dispose = cc_budslink_dispose;

    signals[CHANGED] = g_signal_new ("changed", G_TYPE_FROM_CLASS (klass), G_SIGNAL_RUN_LAST, 0, NULL, NULL, NULL,
                                     G_TYPE_NONE, 0);
}

static void
cc_budslink_init (CcBudsLink *self)
{
    g_autoptr(GError) error = NULL;

    self->devices = g_hash_table_new_full (g_str_hash, g_str_equal, g_free, (GDestroyNotify) device_free);
    self->connection = g_bus_get_sync (G_BUS_TYPE_SESSION, NULL, &error);
    if (self->connection == NULL) {
        g_warning ("No session bus: %s", error->message);
        return;
    }
    self->watch_id = g_bus_watch_name_on_connection (self->connection, BUS_NAME, G_BUS_NAME_WATCHER_FLAGS_NONE,
                                                     on_service_appeared, on_service_vanished, self, NULL);
    /* Installed or removed while Settings is open. */
    self->app_info_monitor = g_app_info_monitor_get ();
    g_signal_connect_object (self->app_info_monitor, "changed", G_CALLBACK (on_app_info_changed), self,
                             G_CONNECT_SWAPPED);
}

CcBudsLink *
cc_budslink_new (void)
{
    return g_object_new (CC_TYPE_BUDSLINK, NULL);
}

gboolean
cc_budslink_is_installed (void)
{
    g_autoptr(GDesktopAppInfo) info = g_desktop_app_info_new (CC_BUDSLINK_APP_ID ".desktop");

    return info != NULL;
}

void
cc_budslink_set_wanted (CcBudsLink *self, gboolean wanted)
{
    self->wanted = wanted;
    sync_hold (self);
}

gboolean
cc_budslink_has_device (CcBudsLink *self, const char *path)
{
    return lookup (self, path) != NULL;
}

char *
cc_budslink_get_icon (CcBudsLink *self, const char *path)
{
    Device *device = lookup (self, path);

    return device != NULL ? icon_name_of (get_text (device->config, "commonIcon", 0)) : NULL;
}

GPtrArray *
cc_budslink_get_batteries (CcBudsLink *self, const char *path)
{
    GPtrArray *batteries = g_ptr_array_new_with_free_func ((GDestroyNotify) cc_bt_battery_free);
    Device *device = lookup (self, path);

    for (int n = 1; device != NULL && n <= 3; n++) {
        const char *icon = get_text (device->config, "battery#Icon", n);
        const char *status = get_text (device->state, "battery#Status", n);
        int level = get_number (device->state, "battery#Level", n);
        g_autofree char *icon_name = icon_name_of (icon);

        /* Not reported now, e.g. an earbud in a closed case. */
        if (icon_name == NULL || level <= 0 || g_strcmp0 (status, "disconnected") == 0
            || g_strcmp0 (status, "not-reported") == 0)
            continue;
        g_ptr_array_add (batteries, cc_bt_battery_new (battery_kind_of (icon), icon_name, level,
                                                       g_strcmp0 (status, "charging") == 0));
    }
    return batteries;
}

GPtrArray *
cc_budslink_get_toggles (CcBudsLink *self, const char *path)
{
    GPtrArray *toggles = g_ptr_array_new_with_free_func ((GDestroyNotify) toggle_free);
    Device *device = lookup (self, path);

    for (int id = 1; device != NULL && id <= 2; id++) {
        CcBudsLinkToggle *toggle;

        if (!get_number (device->state, "toggle#Visible", id))
            continue;
        toggle = g_new0 (CcBudsLinkToggle, 1);
        toggle->id = id;
        toggle->title = g_strdup (get_text (device->config, "toggle#Title", id));
        toggle->value = get_number (device->state, "toggle#State", id);
        toggle->choices = g_ptr_array_new_with_free_func ((GDestroyNotify) choice_free);
        for (int index = 1; index <= 4; index++) {
            const char *icon = get_text (device->config, id == 1 ? "toggle1Button#Icon" : "toggle2Button#Icon", index);
            const char *name = get_text (device->config, id == 1 ? "toggle1Button#Name" : "toggle2Button#Name", index);
            CcBudsLinkChoice *choice;

            if (icon == NULL || *icon == '\0')
                continue;
            choice = g_new0 (CcBudsLinkChoice, 1);
            choice->index = index;
            choice->name = g_strdup (name != NULL ? name : "");
            choice->icon = icon_name_of (icon);
            choice->active = index == toggle->value;
            g_ptr_array_add (toggle->choices, choice);
        }
        if (toggle->choices->len >= 2)
            g_ptr_array_add (toggles, toggle);
        else
            toggle_free (toggle);
    }
    return toggles;
}

CcBudsLinkBox *
cc_budslink_get_box (CcBudsLink *self, const char *path)
{
    Device *device = lookup (self, path);
    g_autoptr(GPtrArray) types = NULL;
    const char *type;
    CcBudsLinkBox *box;
    int id;

    if (device == NULL)
        return NULL;
    id = get_number (device->state, "optionsBoxVisible", 0);
    if (id < 1 || id > 4)
        return NULL;
    types = get_choices (device->config, "optionsBox#", id, 1);
    if (types->len == 0)
        return NULL;
    type = ((CcBudsLinkChoice *) g_ptr_array_index (types, 0))->name;

    box = g_new0 (CcBudsLinkBox, 1);
    box->id = id;
    if (g_str_equal (type, "slider")) {
        box->type = CC_BUDSLINK_BOX_SLIDER;
        box->title = g_strdup (get_text (device->config, "box#SliderTitle", id));
        box->value = CLAMP (get_number (device->state, "box#SliderValue", id), 0, 100);
    } else if (g_str_equal (type, "check-button")) {
        box->type = CC_BUDSLINK_BOX_CHECKS;
        box->choices = get_choices (device->config, "box#CheckButton", id, 2);
        for (guint i = 0; i < box->choices->len; i++) {
            CcBudsLinkChoice *choice = g_ptr_array_index (box->choices, i);

            choice->active = get_number (device->state,
                                         choice->index == 1 ? "box#CheckButton1State" : "box#CheckButton2State", id) != 0;
        }
    } else if (g_str_equal (type, "radio-button")) {
        box->type = CC_BUDSLINK_BOX_RADIO;
        box->title = g_strdup (get_text (device->config, "box#RadioTitle", id));
        box->value = get_number (device->state, "box#RadioButtonState", id);
        box->choices = get_choices (device->config, "box#RadioButton", id, 4);
    } else {
        g_clear_pointer (&box, cc_budslink_box_free);
    }
    return box;
}

/* ---- actions ------------------------------------------------------------- */

static void
on_action_called (GObject *source, GAsyncResult *res, gpointer data)
{
    g_autofree char *action = data;
    g_autoptr(GError) error = NULL;
    g_autoptr(GVariant) result = g_dbus_proxy_call_finish (G_DBUS_PROXY (source), res, &error);

    if (result == NULL)
        g_message ("BudsLink %s: %s", action, error->message);
}

/* Takes `action`. */
static void
call_action (CcBudsLink *self, const char *path, char *action, int value)
{
    Device *device = lookup (self, path);

    if (device != NULL)
        g_dbus_proxy_call (device->proxy, "UiAction", g_variant_new ("(si)", action, value), G_DBUS_CALL_FLAGS_NONE, -1,
                           NULL, on_action_called, action);
    else
        g_free (action);
}

void
cc_budslink_set_toggle (CcBudsLink *self, const char *path, int id, int index)
{
    call_action (self, path, g_strdup_printf ("toggle%dState", id), index);
}

void
cc_budslink_set_slider (CcBudsLink *self, const char *path, int id, int value)
{
    call_action (self, path, g_strdup_printf ("box%dSliderValue", id), value);
}

void
cc_budslink_set_slider_dragging (CcBudsLink *self, const char *path, int id, gboolean dragging)
{
    call_action (self, path, g_strdup_printf ("box%dSliderIsDragging", id), dragging ? 1 : 0);
}

void
cc_budslink_set_check (CcBudsLink *self, const char *path, int id, int index, gboolean active)
{
    call_action (self, path, g_strdup_printf ("box%dCheckButton%dState", id, index), active ? 1 : 0);
}

void
cc_budslink_set_radio (CcBudsLink *self, const char *path, int id, int index)
{
    call_action (self, path, g_strdup_printf ("box%dRadioButtonState", id), index);
}

void
cc_budslink_open_settings (CcBudsLink *self, const char *path)
{
    Device *device = lookup (self, path);
    g_autoptr(GDesktopAppInfo) info = NULL;
    g_autoptr(GError) error = NULL;

    if (device != NULL && get_number (device->config, "showSettingsButton", 0)) {
        call_action (self, path, g_strdup ("settingsButtonClicked"), 0);
        return;
    }
    info = g_desktop_app_info_new (CC_BUDSLINK_APP_ID ".desktop");
    if (info == NULL || !g_app_info_launch (G_APP_INFO (info), NULL, NULL, &error))
        g_warning ("Failed to open BudsLink: %s", error != NULL ? error->message : "not installed");
}
