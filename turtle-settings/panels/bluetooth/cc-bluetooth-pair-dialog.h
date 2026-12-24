/* cc-bluetooth-pair-dialog.h
 *
 * turtle-shell: "Pair New Device": looks for devices for as long as it's
 * open, pairs and connects the one that's clicked, and shows the codes and
 * questions that come with it. cc-bluetooth-pairing.c opens it, and passes on
 * what BlueZ asks.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include <adwaita.h>

#include "cc-bluetooth-store.h"

G_BEGIN_DECLS

#define CC_TYPE_BLUETOOTH_PAIR_DIALOG (cc_bluetooth_pair_dialog_get_type ())
G_DECLARE_FINAL_TYPE (CcBluetoothPairDialog, cc_bluetooth_pair_dialog, CC, BLUETOOTH_PAIR_DIALOG, AdwDialog)

/* `search`: looks for devices. Otherwise it only shows what another device
 * asks, and closes with the answer. */
CcBluetoothPairDialog *cc_bluetooth_pair_dialog_new (CcBluetoothStore *store, gboolean search);

/* Whether the user is pairing the device at `path` in it. */
gboolean cc_bluetooth_pair_dialog_is_pairing (CcBluetoothPairDialog *self, const char *path);

/* The user's answer; `text` is what's in the entry, or NULL without one. */
typedef void (*CcBluetoothAnswerFunc) (gboolean accepted, const char *text, gpointer data);

/* Asks about the device at `path`, showing `code` or an entry with `text`
 * (either may be NULL). `func` is called exactly once, also when the dialog
 * is closed or something else takes the question's place. */
void cc_bluetooth_pair_dialog_ask (CcBluetoothPairDialog *self,
                                   const char            *path,
                                   const char            *title,
                                   const char            *body,
                                   const char            *code,
                                   const char            *text,
                                   const char            *accept_label,
                                   CcBluetoothAnswerFunc  func,
                                   gpointer               data);

/* Shows a code to enter on the device; `n_entered` characters of it were. */
void cc_bluetooth_pair_dialog_show_code (CcBluetoothPairDialog *self,
                                         const char            *path,
                                         const char            *body,
                                         const char            *code,
                                         guint                  n_entered);

/* BlueZ took its last question or code back. */
void cc_bluetooth_pair_dialog_withdraw (CcBluetoothPairDialog *self);

G_END_DECLS
