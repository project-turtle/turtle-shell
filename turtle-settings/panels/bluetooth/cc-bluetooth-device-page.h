/* cc-bluetooth-device-page.h
 *
 * turtle-shell: the page of one paired device: its batteries, connecting it,
 * playing the sound on it and using its microphone, BudsLink's controls, the
 * name and icon Turtle shows, and forgetting it.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include <adwaita.h>

#include "cc-bluetooth-store.h"

G_BEGIN_DECLS

#define CC_TYPE_BLUETOOTH_DEVICE_PAGE (cc_bluetooth_device_page_get_type ())
G_DECLARE_FINAL_TYPE (CcBluetoothDevicePage, cc_bluetooth_device_page, CC, BLUETOOTH_DEVICE_PAGE, AdwNavigationPage)

/* Emits "gone" when the device isn't paired any more, and "open-panel" with
 * the id of another Settings panel to open. */
AdwNavigationPage *cc_bluetooth_device_page_new (CcBluetoothStore *store, const char *path);

G_END_DECLS
