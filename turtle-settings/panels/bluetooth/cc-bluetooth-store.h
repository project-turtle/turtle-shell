/* cc-bluetooth-store.h
 *
 * turtle-shell: Turtle's view of the Bluetooth devices for the Bluetooth page:
 * the devices themselves (libgnome-bluetooth), each earbud's battery and the
 * noise control (BudsLink), the names and icons given in Turtle, and which
 * one the sound plays on. The C twin of the shell's
 * js/ui/turtle/bluetooth/store.js, sharing its settings
 * (org.gnome.shell.turtle.bluetooth), so both show the same.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include "cc-bluetooth-lib.h"
#include "cc-bluetooth-sound.h"
#include "cc-budslink.h"

G_BEGIN_DECLS

/* A battery at or below this shows as low (amber). */
#define CC_BLUETOOTH_LOW_LEVEL 20

#define CC_TYPE_BLUETOOTH_STORE (cc_bluetooth_store_get_type ())
G_DECLARE_FINAL_TYPE (CcBluetoothStore, cc_bluetooth_store, CC, BLUETOOTH_STORE, GObject)

/* Signals: "changed" (anything about the devices or the adapter; once per
 * main loop turn) and "error" (a sentence for the user). */
CcBluetoothStore *cc_bluetooth_store_new (void);

BluetoothClient *cc_bluetooth_store_get_client (CcBluetoothStore *self);
CcBluetoothSound *cc_bluetooth_store_get_sound (CcBluetoothStore *self);
CcBudsLink *cc_bluetooth_store_get_budslink (CcBluetoothStore *self);

gboolean cc_bluetooth_store_get_powered (CcBluetoothStore *self);

/* The object paths of the paired devices: connected ones first, then the most
 * recently connected, then by name. */
GStrv cc_bluetooth_store_list_paired (CcBluetoothStore *self);

/* The object paths of the devices that aren't paired and are close by. */
GStrv cc_bluetooth_store_list_nearby (CcBluetoothStore *self);

/* About the device at an object path. Unknown paths have no values. */
gboolean cc_bluetooth_store_has_device (CcBluetoothStore *self, const char *path);
BluetoothDevice *cc_bluetooth_store_dup_device (CcBluetoothStore *self, const char *path);
gboolean cc_bluetooth_store_is_paired (CcBluetoothStore *self, const char *path);
gboolean cc_bluetooth_store_is_connected (CcBluetoothStore *self, const char *path);
gboolean cc_bluetooth_store_is_connectable (CcBluetoothStore *self, const char *path);
char *cc_bluetooth_store_get_address (CcBluetoothStore *self, const char *path);
guint cc_bluetooth_store_get_device_type (CcBluetoothStore *self, const char *path);
GStrv cc_bluetooth_store_get_uuids (CcBluetoothStore *self, const char *path);

/* The name and icon Turtle shows, and the device's own. */
char *cc_bluetooth_store_get_name (CcBluetoothStore *self, const char *path);
char *cc_bluetooth_store_get_original_name (CcBluetoothStore *self, const char *path);
char *cc_bluetooth_store_get_icon (CcBluetoothStore *self, const char *path);

/* What's given in Turtle, by its name in the settings (as in the shell's
 * store.js): NULL when there's none, or to reset it. */
#define CC_BLUETOOTH_CUSTOM_NAME "name"
#define CC_BLUETOOTH_CUSTOM_ICON "icon"
#define CC_BLUETOOTH_CUSTOM_CASE_ICON "caseIcon"
gboolean cc_bluetooth_store_can_customize (CcBluetoothStore *self);
char *cc_bluetooth_store_get_custom (CcBluetoothStore *self, const char *path, const char *what);
void cc_bluetooth_store_set_custom (CcBluetoothStore *self, const char *path, const char *what, const char *value);

/* Its batteries (CcBtBattery): the left earbud, the case and the right one,
 * or a single one; none when it isn't connected or doesn't tell. */
GPtrArray *cc_bluetooth_store_get_batteries (CcBluetoothStore *self, const char *path);
/* "80%" or "L 80% · R 76%" (NULL for none), and whether it's low. */
char *cc_bluetooth_store_get_battery_text (CcBluetoothStore *self, const char *path, gboolean *low);

/* Connecting (or disconnecting) takes a while: busy until it's done. */
void cc_bluetooth_store_set_connected (CcBluetoothStore *self, const char *path, gboolean connected);
gboolean cc_bluetooth_store_is_busy (CcBluetoothStore *self, const char *path);

/* Whether the device may connect by itself: BlueZ's "trusted". Without it, a
 * paired device only connects when asked to from here. */
gboolean cc_bluetooth_store_get_auto_connect (CcBluetoothStore *self, const char *path);
void cc_bluetooth_store_set_auto_connect (CcBluetoothStore *self, const char *path, gboolean auto_connect);

/* Whether the shell's quick settings leave the device out. */
gboolean cc_bluetooth_store_can_hide (CcBluetoothStore *self);
gboolean cc_bluetooth_store_is_hidden (CcBluetoothStore *self, const char *path);
void cc_bluetooth_store_set_hidden (CcBluetoothStore *self, const char *path, gboolean hidden);

void cc_bluetooth_store_remove_device (CcBluetoothStore *self, const char *path);

G_END_DECLS
