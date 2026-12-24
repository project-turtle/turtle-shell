/* cc-bluetooth-sound.h
 *
 * turtle-shell: which Bluetooth device the sound plays on, whose microphone
 * is in use, and switching to them (or back). The C twin of the shell's
 * js/ui/turtle/bluetooth/sound.js.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include <glib-object.h>

G_BEGIN_DECLS

typedef enum {
    CC_BLUETOOTH_SOUND_OUTPUT,
    CC_BLUETOOTH_SOUND_INPUT,
    CC_BLUETOOTH_SOUND_N_DIRECTIONS,
} CcBluetoothSoundDirection;

#define CC_TYPE_BLUETOOTH_SOUND (cc_bluetooth_sound_get_type ())
G_DECLARE_FINAL_TYPE (CcBluetoothSound, cc_bluetooth_sound, CC, BLUETOOTH_SOUND, GObject)

/* Emits "changed". */
CcBluetoothSound *cc_bluetooth_sound_new (void);

/* Whether the device at `address` has a sound output (or a microphone). */
gboolean cc_bluetooth_sound_has (CcBluetoothSound *self, CcBluetoothSoundDirection direction, const char *address);

/* Whether the sound plays on it (or its microphone is the one in use). */
gboolean cc_bluetooth_sound_is_active (CcBluetoothSound         *self,
                                       CcBluetoothSoundDirection direction,
                                       const char               *address);

/* The name of the output (or microphone) in use, NULL when there's none. */
char *cc_bluetooth_sound_get_active_name (CcBluetoothSound *self, CcBluetoothSoundDirection direction);

/* Whether there's another output (or microphone) to go back to. */
gboolean cc_bluetooth_sound_can_leave (CcBluetoothSound *self, CcBluetoothSoundDirection direction);

/* Plays (or records) on the device, or goes back to the last output (or
 * microphone) that wasn't Bluetooth. */
void cc_bluetooth_sound_set_active (CcBluetoothSound         *self,
                                    CcBluetoothSoundDirection direction,
                                    const char               *address,
                                    gboolean                  active);

G_END_DECLS
