/* cc-bluetooth-obex.h
 *
 * turtle-shell: receives files sent over Bluetooth while the Bluetooth page is
 * open, and puts them in Downloads. Paired devices just send; others are asked
 * about in a notification.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include "cc-bluetooth-store.h"

G_BEGIN_DECLS

#define CC_TYPE_BLUETOOTH_OBEX (cc_bluetooth_obex_get_type ())
G_DECLARE_FINAL_TYPE (CcBluetoothObex, cc_bluetooth_obex, CC, BLUETOOTH_OBEX, GObject)

/* Receives until it's disposed. Files on their way then still arrive. */
CcBluetoothObex *cc_bluetooth_obex_new (CcBluetoothStore *store);

G_END_DECLS
