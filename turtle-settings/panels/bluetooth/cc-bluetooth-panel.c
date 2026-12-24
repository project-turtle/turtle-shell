/*
 *
 *  Copyright (C) 2013  Bastien Nocera <hadess@hadess.net>
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 *
 *  This program is distributed in the hope that it will be useful,
 *  but WITHOUT ANY WARRANTY; without even the implied warranty of
 *  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 *  GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License
 *  along with this program; if not, write to the Free Software
 *  Foundation, Inc., 51 Franklin St, Fifth Floor, Boston, MA  02110-1301  USA
 *
 */

#ifdef HAVE_CONFIG_H
#include <config.h>
#endif

#include <adwaita.h>

#include <shell/cc-object-storage.h>
#include <shell/cc-window.h>

#include "cc-bluetooth-device-page.h"
#include "cc-bluetooth-device-row.h"
#include "cc-bluetooth-obex.h"
#include "cc-bluetooth-pairing.h"
#include "cc-bluetooth-panel.h"
#include "cc-bluetooth-resources.h"
#include "cc-bluetooth-store.h"

/* turtle-shell: the page is Turtle's own, in place of gnome-bluetooth's
 * BluetoothSettingsWidget: the same devices, names, batteries and controls as
 * Bluetooth in the quick settings (js/ui/turtle/bluetooth/), and pairing in a
 * window of its own (cc-bluetooth-pairing.h). */

/* How long the switch waits for Bluetooth to turn on or off. */
#define SWITCH_TIMEOUT_SECONDS 10

struct _CcBluetoothPanel {
    CcPanel parent_instance;

    GtkSwitch *enable_switch;
    GtkWidget *pair_row;
    GtkWidget *connected_group;
    GtkListBox *connected_list;
    GtkWidget *paired_group;
    GtkListBox *paired_list;
    AdwToastOverlay *toast_overlay;
    GtkStack *stack;
    AdwBanner *budslink_banner;
    GAppInfoMonitor *app_info_monitor;

    CcBluetoothStore *store;
    CcBluetoothPairing *pairing;
    CcBluetoothObex *obex;
    GHashTable *rows; /* path → CcBluetoothDeviceRow */

    /* Killswitch */
    GDBusProxy *rfkill;
    GDBusProxy *properties;
    gboolean airplane_mode;
    gboolean bt_airplane_mode;
    gboolean hardware_airplane_mode;
    gboolean has_airplane_mode;

    /* While Bluetooth turns on or off, the switch shows what's coming. */
    guint switching_id;
    gboolean switching_to;
};

CC_PANEL_REGISTER (CcBluetoothPanel, cc_bluetooth_panel)

static void sync_panel (CcBluetoothPanel *self);

static const char *
cc_bluetooth_panel_get_help_uri (CcPanel *panel)
{
    return "help:gnome-help/bluetooth";
}

/* ---- on and off ---------------------------------------------------------- */

static gboolean
switching_timeout_cb (gpointer user_data)
{
    CcBluetoothPanel *self = CC_BLUETOOTH_PANEL (user_data);

    self->switching_id = 0;
    sync_panel (self);
    return G_SOURCE_REMOVE;
}

static void
bluetooth_airplane_mode_set_cb (GObject *source_object, GAsyncResult *res, gpointer user_data)
{
    g_autoptr(GVariant) ret = NULL;
    g_autoptr(GError) error = NULL;
    CcBluetoothPanel *self;

    ret = g_dbus_proxy_call_finish (G_DBUS_PROXY (source_object), res, &error);
    if (g_error_matches (error, G_IO_ERROR, G_IO_ERROR_CANCELLED))
        return;

    self = CC_BLUETOOTH_PANEL (user_data);
    if (ret == NULL) {
        g_warning ("Failed to change the Bluetooth killswitch: %s", error->message);
        g_clear_handle_id (&self->switching_id, g_source_remove);
        sync_panel (self);
    } else if (self->switching_id != 0 && self->switching_to && !cc_bluetooth_store_get_powered (self->store)) {
        g_object_set (cc_bluetooth_store_get_client (self->store), "default-adapter-powered", TRUE, NULL);
    }
}

static gboolean
enable_switch_state_set_cb (CcBluetoothPanel *self, gboolean state)
{
    g_debug ("Power switched to %s", state ? "on" : "off");
    if (self->properties == NULL)
        return TRUE;

    g_clear_handle_id (&self->switching_id, g_source_remove);
    self->switching_id = g_timeout_add_seconds (SWITCH_TIMEOUT_SECONDS, switching_timeout_cb, self);
    self->switching_to = state;
    g_dbus_proxy_call (self->properties, "Set",
                       g_variant_new_parsed ("('org.gnome.SettingsDaemon.Rfkill', 'BluetoothAirplaneMode', %v)",
                                             g_variant_new_boolean (!state)),
                       G_DBUS_CALL_FLAGS_NONE, -1, cc_panel_get_cancellable (CC_PANEL (self)),
                       bluetooth_airplane_mode_set_cb, self);

    return TRUE;
}

static void
airplane_mode_off_button_clicked_cb (CcBluetoothPanel *self)
{
    g_debug ("Airplane Mode Off clicked, disabling airplane mode");
    if (self->rfkill == NULL)
        return;
    g_dbus_proxy_call (self->rfkill, "org.freedesktop.DBus.Properties.Set",
                       g_variant_new_parsed ("('org.gnome.SettingsDaemon.Rfkill',"
                                             "'AirplaneMode', %v)",
                                             g_variant_new_boolean (FALSE)),
                       G_DBUS_CALL_FLAGS_NONE, -1, cc_panel_get_cancellable (CC_PANEL (self)), NULL, NULL);
}

static gboolean
get_rfkill_flag (CcBluetoothPanel *self, const char *property)
{
    g_autoptr(GVariant) value = NULL;

    if (self->rfkill != NULL)
        value = g_dbus_proxy_get_cached_property (self->rfkill, property);
    return value != NULL && g_variant_get_boolean (value);
}

static void
airplane_mode_changed (CcBluetoothPanel *self)
{
    self->airplane_mode = get_rfkill_flag (self, "AirplaneMode");
    self->bt_airplane_mode = get_rfkill_flag (self, "BluetoothAirplaneMode");
    self->hardware_airplane_mode = get_rfkill_flag (self, "BluetoothHardwareAirplaneMode");
    self->has_airplane_mode = get_rfkill_flag (self, "BluetoothHasAirplaneMode");
    g_debug ("Updating airplane mode: BluetoothHasAirplaneMode %d, BluetoothHardwareAirplaneMode %d, "
             "BluetoothAirplaneMode %d, AirplaneMode %d",
             self->has_airplane_mode, self->hardware_airplane_mode, self->bt_airplane_mode, self->airplane_mode);

    sync_panel (self);
}

/* ---- BudsLink ------------------------------------------------------------ */

/* turtle-shell: BudsLink (io.github.maniacx.BudsLink on Flathub) is a
 * separate app; with it installed, Turtle Shell shows each earbud's battery
 * and controls such as noise cancellation (js/ui/turtle/bluetooth/). The
 * banner only points to it while it isn't installed. */
static void
update_budslink_banner (CcBluetoothPanel *self)
{
    adw_banner_set_revealed (self->budslink_banner,
                             gtk_widget_get_visible (self->pair_row)
                                 && g_strcmp0 (gtk_stack_get_visible_child_name (self->stack), "bluetooth-page") == 0
                                 && !cc_budslink_is_installed ());
}

static void
budslink_web_page_launched_cb (GObject *source, GAsyncResult *res, gpointer user_data)
{
    g_autoptr(GError) error = NULL;

    if (!gtk_uri_launcher_launch_finish (GTK_URI_LAUNCHER (source), res, &error))
        g_warning ("Failed to open the BudsLink page: %s", error->message);
}

static void
budslink_store_launched_cb (GObject *source, GAsyncResult *res, gpointer user_data)
{
    g_autoptr(GtkWindow) window = user_data;
    g_autoptr(GError) error = NULL;
    g_autoptr(GtkUriLauncher) web = NULL;

    if (gtk_uri_launcher_launch_finish (GTK_URI_LAUNCHER (source), res, &error))
        return;

    /* No software center for appstream: links: the Flathub page. */
    web = gtk_uri_launcher_new ("https://flathub.org/apps/" CC_BUDSLINK_APP_ID);
    gtk_uri_launcher_launch (web, window, NULL, budslink_web_page_launched_cb, NULL);
}

static void
budslink_banner_clicked_cb (CcBluetoothPanel *self)
{
    g_autoptr(GtkUriLauncher) launcher = gtk_uri_launcher_new ("appstream://" CC_BUDSLINK_APP_ID);
    GtkRoot *root = gtk_widget_get_root (GTK_WIDGET (self));
    GtkWindow *window = GTK_IS_WINDOW (root) ? GTK_WINDOW (root) : NULL;

    gtk_uri_launcher_launch (launcher, window, NULL, budslink_store_launched_cb,
                             window ? g_object_ref (window) : NULL);
}

/* ---- the devices --------------------------------------------------------- */

static void
device_page_gone_cb (CcBluetoothPanel *self)
{
    cc_panel_close_subpages (CC_PANEL (self));
}

static void
device_page_open_panel_cb (CcBluetoothPanel *self, const char *panel)
{
    CcWindow *window = CC_WINDOW (cc_panel_get_toplevel (CC_PANEL (self)));
    g_autoptr(GError) error = NULL;

    if (!cc_window_set_active_panel_from_id (window, panel, NULL, &error))
        g_warning ("Failed to activate '%s' panel: %s", panel, error->message);
}

static void
device_row_activated_cb (CcBluetoothPanel *self, CcBluetoothDeviceRow *row)
{
    AdwNavigationPage *page = cc_bluetooth_device_page_new (self->store, cc_bluetooth_device_row_get_path (row));

    g_signal_connect_object (page, "gone", G_CALLBACK (device_page_gone_cb), self, G_CONNECT_SWAPPED);
    g_signal_connect_object (page, "open-panel", G_CALLBACK (device_page_open_panel_cb), self, G_CONNECT_SWAPPED);
    cc_panel_push_subpage (CC_PANEL (self), page);
}

/* Puts the device's row at `position` of `list`, where it usually is. */
static void
place_row (CcBluetoothPanel *self, const char *path, GtkListBox *list, int position)
{
    GtkWidget *row = g_hash_table_lookup (self->rows, path);
    GtkWidget *parent;
    GtkRoot *root;
    GtkWidget *focus;
    gboolean had_focus;

    if (row == NULL) {
        row = cc_bluetooth_device_row_new (self->store, path);
        g_signal_connect_object (row, "activated", G_CALLBACK (device_row_activated_cb), self, G_CONNECT_SWAPPED);
        g_hash_table_insert (self->rows, g_strdup (path), g_object_ref_sink (row));
    } else {
        cc_bluetooth_device_row_sync (CC_BLUETOOTH_DEVICE_ROW (row));
    }

    parent = gtk_widget_get_parent (row);
    if (parent == GTK_WIDGET (list) && gtk_list_box_row_get_index (GTK_LIST_BOX_ROW (row)) == position)
        return;
    root = gtk_widget_get_root (row);
    focus = root != NULL ? gtk_root_get_focus (root) : NULL;
    had_focus = focus != NULL && (focus == row || gtk_widget_is_ancestor (focus, row));
    if (parent != NULL)
        gtk_list_box_remove (GTK_LIST_BOX (parent), row);
    gtk_list_box_insert (list, row, position);
    if (had_focus)
        gtk_widget_grab_focus (row);
}

static void
sync_devices (CcBluetoothPanel *self, gboolean powered)
{
    g_auto(GStrv) paths = powered ? cc_bluetooth_store_list_paired (self->store) : g_new0 (char *, 1);
    int n_connected = 0, n_paired = 0;
    GHashTableIter iter;
    gpointer path, row;

    g_hash_table_iter_init (&iter, self->rows);
    while (g_hash_table_iter_next (&iter, &path, &row)) {
        if (g_strv_contains ((const char *const *) paths, path))
            continue;
        gtk_list_box_remove (GTK_LIST_BOX (gtk_widget_get_parent (row)), row);
        g_hash_table_iter_remove (&iter);
    }
    for (guint i = 0; paths[i] != NULL; i++) {
        if (cc_bluetooth_store_is_connected (self->store, paths[i]))
            place_row (self, paths[i], self->connected_list, n_connected++);
        else
            place_row (self, paths[i], self->paired_list, n_paired++);
    }
    gtk_widget_set_visible (self->connected_group, n_connected > 0);
    gtk_widget_set_visible (self->paired_group, n_paired > 0);
}

static void
sync_panel (CcBluetoothPanel *self)
{
    gboolean powered = !self->bt_airplane_mode && cc_bluetooth_store_get_powered (self->store);
    const char *page = "bluetooth-page";

    if (!self->has_airplane_mode)
        page = "no-devices-page";
    else if (self->hardware_airplane_mode)
        page = "hw-airplane-page";
    else if (self->airplane_mode)
        page = "airplane-page";

    if (self->switching_id != 0 && powered == self->switching_to)
        g_clear_handle_id (&self->switching_id, g_source_remove);
    g_signal_handlers_block_by_func (self->enable_switch, enable_switch_state_set_cb, self);
    if (self->switching_id == 0)
        gtk_switch_set_active (self->enable_switch, powered);
    gtk_switch_set_state (self->enable_switch, powered);
    g_signal_handlers_unblock_by_func (self->enable_switch, enable_switch_state_set_cb, self);

    gtk_widget_set_visible (self->pair_row, powered);
    sync_devices (self, powered);
    gtk_stack_set_visible_child_name (self->stack, page);
    update_budslink_banner (self);
}

static void
pair_row_activated_cb (CcBluetoothPanel *self)
{
    cc_bluetooth_pairing_open (self->pairing);
}

static void
store_error_cb (CcBluetoothPanel *self, const char *message)
{
    AdwToast *toast = adw_toast_new (message);

    /* It may have a device's name in it. */
    adw_toast_set_use_markup (toast, FALSE);
    adw_toast_overlay_add_toast (self->toast_overlay, toast);
}

/* -------------------------------------------------------------------------- */

static void
load_style (void)
{
    static gboolean loaded;
    GdkDisplay *display = gdk_display_get_default ();
    g_autoptr(GtkCssProvider) provider = NULL;

    if (loaded)
        return;
    loaded = TRUE;

    provider = gtk_css_provider_new ();
    gtk_css_provider_load_from_resource (provider, "/org/gnome/control-center/bluetooth/bluetooth.css");
    gtk_style_context_add_provider_for_display (display, GTK_STYLE_PROVIDER (provider),
                                                GTK_STYLE_PROVIDER_PRIORITY_APPLICATION);
    /* Turtle Shell's device icons. */
    gtk_icon_theme_add_resource_path (gtk_icon_theme_get_for_display (display),
                                      "/org/gnome/control-center/bluetooth/icons");
}

static void
cc_bluetooth_panel_dispose (GObject *object)
{
    CcBluetoothPanel *self = CC_BLUETOOTH_PANEL (object);

    g_clear_handle_id (&self->switching_id, g_source_remove);
    if (self->pairing != NULL)
        g_object_run_dispose (G_OBJECT (self->pairing));
    g_clear_object (&self->pairing);
    if (self->obex != NULL)
        g_object_run_dispose (G_OBJECT (self->obex));
    g_clear_object (&self->obex);
    g_clear_pointer (&self->rows, g_hash_table_unref);
    g_clear_object (&self->store);
    g_clear_object (&self->properties);
    g_clear_object (&self->rfkill);
    g_clear_object (&self->app_info_monitor);

    G_OBJECT_CLASS (cc_bluetooth_panel_parent_class)->dispose (object);
}

static void
cc_bluetooth_panel_class_init (CcBluetoothPanelClass *klass)
{
    GObjectClass *object_class = G_OBJECT_CLASS (klass);
    GtkWidgetClass *widget_class = GTK_WIDGET_CLASS (klass);
    CcPanelClass *panel_class = CC_PANEL_CLASS (klass);

    object_class->dispose = cc_bluetooth_panel_dispose;

    panel_class->get_help_uri = cc_bluetooth_panel_get_help_uri;

    gtk_widget_class_set_template_from_resource (widget_class,
                                                 "/org/gnome/control-center/bluetooth/cc-bluetooth-panel.ui");

    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPanel, enable_switch);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPanel, pair_row);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPanel, connected_group);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPanel, connected_list);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPanel, paired_group);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPanel, paired_list);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPanel, toast_overlay);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPanel, stack);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPanel, budslink_banner);

    gtk_widget_class_bind_template_callback (widget_class, airplane_mode_off_button_clicked_cb);
    gtk_widget_class_bind_template_callback (widget_class, budslink_banner_clicked_cb);
    gtk_widget_class_bind_template_callback (widget_class, enable_switch_state_set_cb);
    gtk_widget_class_bind_template_callback (widget_class, pair_row_activated_cb);
}

static void
cc_bluetooth_panel_init (CcBluetoothPanel *self)
{
    g_resources_register (cc_bluetooth_get_resource ());
    load_style ();

    gtk_widget_init_template (GTK_WIDGET (self));

    self->rows = g_hash_table_new_full (g_str_hash, g_str_equal, g_free, g_object_unref);
    self->store = cc_bluetooth_store_new ();
    g_signal_connect_object (self->store, "changed", G_CALLBACK (sync_panel), self, G_CONNECT_SWAPPED);
    g_signal_connect_object (self->store, "error", G_CALLBACK (store_error_cb), self, G_CONNECT_SWAPPED);
    self->pairing = cc_bluetooth_pairing_new (self->store, GTK_WIDGET (self));
    self->obex = cc_bluetooth_obex_new (self->store);

    /* RFKill */
    self->rfkill = cc_object_storage_create_dbus_proxy_sync (
        G_BUS_TYPE_SESSION, G_DBUS_PROXY_FLAGS_NONE, "org.gnome.SettingsDaemon.Rfkill",
        "/org/gnome/SettingsDaemon/Rfkill", "org.gnome.SettingsDaemon.Rfkill", NULL, NULL);
    self->properties = cc_object_storage_create_dbus_proxy_sync (
        G_BUS_TYPE_SESSION, G_DBUS_PROXY_FLAGS_NONE, "org.gnome.SettingsDaemon.Rfkill",
        "/org/gnome/SettingsDaemon/Rfkill", "org.freedesktop.DBus.Properties", NULL, NULL);

    airplane_mode_changed (self);
    if (self->rfkill != NULL)
        g_signal_connect_object (self->rfkill, "g-properties-changed", G_CALLBACK (airplane_mode_changed), self,
                                 G_CONNECT_SWAPPED);

    /* Installed or removed while Settings is open. */
    self->app_info_monitor = g_app_info_monitor_get ();
    g_signal_connect_object (self->app_info_monitor, "changed", G_CALLBACK (update_budslink_banner), self,
                             G_CONNECT_SWAPPED);
}
