/* cc-bluetooth-device-row.h
 *
 * turtle-shell: a paired device in the lists of the Bluetooth page. Its icon
 * is a round button (blue while connected) that connects or disconnects it, a
 * speaker button plays the sound on it, and the row opens its page.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include <adwaita.h>

#include "cc-bluetooth-store.h"

G_BEGIN_DECLS

#define CC_TYPE_BLUETOOTH_DEVICE_ROW (cc_bluetooth_device_row_get_type ())
G_DECLARE_FINAL_TYPE (CcBluetoothDeviceRow, cc_bluetooth_device_row, CC, BLUETOOTH_DEVICE_ROW, AdwActionRow)

GtkWidget *cc_bluetooth_device_row_new (CcBluetoothStore *store, const char *path);
const char *cc_bluetooth_device_row_get_path (CcBluetoothDeviceRow *self);

/* Shows what the store knows now. */
void cc_bluetooth_device_row_sync (CcBluetoothDeviceRow *self);

/* What a device's state reads as, as markup: its battery (or "Connected"),
 * and that the sound plays on it. NULL when it isn't connected. */
char *cc_bluetooth_describe_state (CcBluetoothStore *store, const char *path);

G_END_DECLS
