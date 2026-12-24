/* cc-bluetooth-pin.h
 *
 * turtle-shell: PINs of devices from before Bluetooth 2.1, from
 * gnome-bluetooth's database (its pin.c isn't exported by the library).
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include "cc-bluetooth-lib.h"

G_BEGIN_DECLS

#define CC_BLUETOOTH_PIN_DIGITS 6

/* The PIN for a device, or NULL when it isn't in the database (or the
 * database isn't installed). "KEYBOARD" (type a random PIN and Return on it),
 * "ICADE" (move its joystick) and "NULL" (don't pair, just connect) are
 * special. `max_digits` is 0 for any length; `confirm` tells whether the PIN
 * is a guess the user should check. */
char *cc_bluetooth_pin_lookup (guint       type,
                               const char *address,
                               const char *name,
                               guint      *max_digits,
                               gboolean   *confirm);

/* A random PIN of `n_digits` (0 for the default). */
char *cc_bluetooth_pin_random (guint n_digits);

/* A random PIN of joystick directions; `display` shows them as arrows. */
char *cc_bluetooth_pin_icade (char **display);

G_END_DECLS
