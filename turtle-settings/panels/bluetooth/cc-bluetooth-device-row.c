/* cc-bluetooth-device-row.c
 *
 * turtle-shell: see cc-bluetooth-device-row.h.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-bluetooth-device-row.h"

#include <glib/gi18n.h>

struct _CcBluetoothDeviceRow {
    AdwActionRow parent_instance;

    CcBluetoothStore *store;
    char *path;

    GtkWidget *icon_button;
    GtkWidget *sound_button;
    GtkWidget *connect_button;
    GtkWidget *spinner;
};

G_DEFINE_FINAL_TYPE (CcBluetoothDeviceRow, cc_bluetooth_device_row, ADW_TYPE_ACTION_ROW)

char *
cc_bluetooth_describe_state (CcBluetoothStore *store, const char *path)
{
    gboolean connected = cc_bluetooth_store_is_connected (store, path);
    g_autofree char *battery = NULL;
    g_autofree char *address = NULL;
    GString *text;
    gboolean low = FALSE;

    if (cc_bluetooth_store_is_busy (store, path))
        return g_strdup (connected ? _("Disconnecting…") : _("Connecting…"));
    if (!connected)
        return NULL;

    battery = cc_bluetooth_store_get_battery_text (store, path, &low);
    text = g_string_new (NULL);
    if (battery == NULL)
        g_string_append (text, _("Connected"));
    else if (low)
        /* libadwaita's warning color. */
        g_string_append_printf (text, "<span foreground=\"%s\">%s</span>",
                                adw_style_manager_get_dark (adw_style_manager_get_default ()) ? "#ffc252" : "#905400",
                                battery);
    else
        g_string_append (text, battery);

    address = cc_bluetooth_store_get_address (store, path);
    if (cc_bluetooth_sound_is_active (cc_bluetooth_store_get_sound (store), CC_BLUETOOTH_SOUND_OUTPUT, address))
        /* Translators: after a device's battery level, e.g. "80% · Playing sound" */
        g_string_append_printf (text, battery != NULL && low ? "<span alpha=\"55%%\"> · %s</span>" : " · %s",
                                _("Playing sound"));
    return g_string_free (text, FALSE);
}

static void
on_connect_clicked (CcBluetoothDeviceRow *self)
{
    cc_bluetooth_store_set_connected (self->store, self->path,
                                      !cc_bluetooth_store_is_connected (self->store, self->path));
}

static void
on_sound_clicked (CcBluetoothDeviceRow *self)
{
    CcBluetoothSound *sound = cc_bluetooth_store_get_sound (self->store);
    g_autofree char *address = cc_bluetooth_store_get_address (self->store, self->path);

    cc_bluetooth_sound_set_active (sound, CC_BLUETOOTH_SOUND_OUTPUT, address,
                                   !cc_bluetooth_sound_is_active (sound, CC_BLUETOOTH_SOUND_OUTPUT, address));
}

static void
set_css_class (GtkWidget *widget, const char *name, gboolean on)
{
    if (on)
        gtk_widget_add_css_class (widget, name);
    else
        gtk_widget_remove_css_class (widget, name);
}

static void
set_label (GtkWidget *button, const char *format, const char *name)
{
    /* Only the names of buttons: the formats are the translated ones below. */
    g_autoptr(GString) label = g_string_new (format);

    g_string_replace (label, "%s", name, 1);
    gtk_accessible_update_property (GTK_ACCESSIBLE (button), GTK_ACCESSIBLE_PROPERTY_LABEL, label->str, -1);
}

void
cc_bluetooth_device_row_sync (CcBluetoothDeviceRow *self)
{
    CcBluetoothSound *sound = cc_bluetooth_store_get_sound (self->store);
    gboolean connected = cc_bluetooth_store_is_connected (self->store, self->path);
    gboolean connectable = cc_bluetooth_store_is_connectable (self->store, self->path);
    gboolean busy = cc_bluetooth_store_is_busy (self->store, self->path);
    g_autofree char *name = cc_bluetooth_store_get_name (self->store, self->path);
    g_autofree char *markup = g_markup_escape_text (name, -1);
    g_autofree char *icon = cc_bluetooth_store_get_icon (self->store, self->path);
    g_autofree char *address = cc_bluetooth_store_get_address (self->store, self->path);
    g_autofree char *state = cc_bluetooth_describe_state (self->store, self->path);
    gboolean playing = cc_bluetooth_sound_is_active (sound, CC_BLUETOOTH_SOUND_OUTPUT, address);
    gboolean can_switch, low;

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (self), markup);
    adw_action_row_set_subtitle (ADW_ACTION_ROW (self), state != NULL ? state : "");
    g_free (cc_bluetooth_store_get_battery_text (self->store, self->path, &low));
    set_css_class (GTK_WIDGET (self), "turtle-bt-low", low);

    gtk_button_set_icon_name (GTK_BUTTON (self->icon_button), icon);
    set_css_class (self->icon_button, "connected", connected);
    gtk_widget_set_sensitive (self->icon_button, !busy && (connected || connectable));
    gtk_widget_set_tooltip_text (self->icon_button, connected ? _("Disconnect") : _("Connect"));
    /* Translators (both): %s is a device name like "MyPhone" */
    set_label (self->icon_button, connected ? _("Disconnect %s") : _("Connect to %s"), name);

    gtk_widget_set_visible (self->sound_button,
                            connected && !busy && cc_bluetooth_sound_has (sound, CC_BLUETOOTH_SOUND_OUTPUT, address));
    set_css_class (self->sound_button, "playing", playing);
    /* Without another output there's nowhere to go: it only tells then. */
    can_switch = !playing || cc_bluetooth_sound_can_leave (sound, CC_BLUETOOTH_SOUND_OUTPUT);
    gtk_widget_set_can_target (self->sound_button, can_switch);
    gtk_widget_set_focusable (self->sound_button, can_switch);
    gtk_widget_set_tooltip_text (self->sound_button, playing ? _("Playing Sound Here") : _("Play Sound Here"));

    gtk_widget_set_visible (self->connect_button, !connected && !busy && connectable);
    set_label (self->connect_button, _("Connect to %s"), name);
    gtk_widget_set_visible (self->spinner, busy);
}

static void
cc_bluetooth_device_row_dispose (GObject *object)
{
    CcBluetoothDeviceRow *self = CC_BLUETOOTH_DEVICE_ROW (object);

    g_clear_object (&self->store);
    g_clear_pointer (&self->path, g_free);

    G_OBJECT_CLASS (cc_bluetooth_device_row_parent_class)->dispose (object);
}

static void
cc_bluetooth_device_row_class_init (CcBluetoothDeviceRowClass *klass)
{
    G_OBJECT_CLASS (klass)->dispose = cc_bluetooth_device_row_dispose;
}

static void
cc_bluetooth_device_row_init (CcBluetoothDeviceRow *self)
{
    AdwActionRow *row = ADW_ACTION_ROW (self);

    adw_preferences_row_set_use_markup (ADW_PREFERENCES_ROW (self), TRUE);
    adw_action_row_set_title_lines (row, 1);
    adw_action_row_set_subtitle_lines (row, 1);
    gtk_list_box_row_set_activatable (GTK_LIST_BOX_ROW (self), TRUE);

    self->icon_button = gtk_button_new ();
    gtk_widget_set_valign (self->icon_button, GTK_ALIGN_CENTER);
    gtk_widget_add_css_class (self->icon_button, "circular");
    gtk_widget_add_css_class (self->icon_button, "turtle-bt-icon");
    g_signal_connect_swapped (self->icon_button, "clicked", G_CALLBACK (on_connect_clicked), self);
    adw_action_row_add_prefix (row, self->icon_button);

    self->sound_button = gtk_button_new_from_icon_name ("audio-volume-high-symbolic");
    gtk_widget_set_valign (self->sound_button, GTK_ALIGN_CENTER);
    gtk_widget_add_css_class (self->sound_button, "circular");
    gtk_widget_add_css_class (self->sound_button, "flat");
    gtk_widget_add_css_class (self->sound_button, "turtle-bt-sound");
    g_signal_connect_swapped (self->sound_button, "clicked", G_CALLBACK (on_sound_clicked), self);
    adw_action_row_add_suffix (row, self->sound_button);

    self->connect_button = gtk_button_new_with_label (_("Connect"));
    gtk_widget_set_valign (self->connect_button, GTK_ALIGN_CENTER);
    g_signal_connect_swapped (self->connect_button, "clicked", G_CALLBACK (on_connect_clicked), self);
    adw_action_row_add_suffix (row, self->connect_button);

    self->spinner = adw_spinner_new ();
    gtk_widget_set_valign (self->spinner, GTK_ALIGN_CENTER);
    adw_action_row_add_suffix (row, self->spinner);

    adw_action_row_add_suffix (row, gtk_image_new_from_icon_name ("go-next-symbolic"));
}

GtkWidget *
cc_bluetooth_device_row_new (CcBluetoothStore *store, const char *path)
{
    CcBluetoothDeviceRow *self = g_object_new (CC_TYPE_BLUETOOTH_DEVICE_ROW, NULL);

    self->store = g_object_ref (store);
    self->path = g_strdup (path);
    cc_bluetooth_device_row_sync (self);
    return GTK_WIDGET (self);
}

const char *
cc_bluetooth_device_row_get_path (CcBluetoothDeviceRow *self)
{
    return self->path;
}
