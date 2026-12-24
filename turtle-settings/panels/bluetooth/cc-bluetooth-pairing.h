/* cc-bluetooth-pairing.h
 *
 * turtle-shell: answers what BlueZ asks while devices pair (its "agent"), for
 * as long as the Bluetooth page is open: codes, PINs and requests of other
 * devices, all in the pairing window (cc-bluetooth-pair-dialog.h).
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include <gtk/gtk.h>

#include "cc-bluetooth-store.h"

G_BEGIN_DECLS

#define CC_TYPE_BLUETOOTH_PAIRING (cc_bluetooth_pairing_get_type ())
G_DECLARE_FINAL_TYPE (CcBluetoothPairing, cc_bluetooth_pairing, CC, BLUETOOTH_PAIRING, GObject)

/* Windows open over `parent`, which isn't owned. */
CcBluetoothPairing *cc_bluetooth_pairing_new (CcBluetoothStore *store, GtkWidget *parent);

/* Opens "Pair New Device". */
void cc_bluetooth_pairing_open (CcBluetoothPairing *self);

G_END_DECLS
