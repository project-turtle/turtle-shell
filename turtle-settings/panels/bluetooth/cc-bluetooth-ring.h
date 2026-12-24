/* cc-bluetooth-ring.h
 *
 * turtle-shell: an icon in a battery ring, as in the shell's Bluetooth menu:
 * the ring fills with the level, amber when low, green with a bolt while
 * charging.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include <gtk/gtk.h>

G_BEGIN_DECLS

#define CC_TYPE_BLUETOOTH_RING (cc_bluetooth_ring_get_type ())
G_DECLARE_FINAL_TYPE (CcBluetoothRing, cc_bluetooth_ring, CC, BLUETOOTH_RING, GtkWidget)

GtkWidget *cc_bluetooth_ring_new (void);
void cc_bluetooth_ring_set (CcBluetoothRing *self, const char *icon_name, int level, gboolean charging);

G_END_DECLS
