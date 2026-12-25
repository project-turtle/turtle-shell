/* cc-bluetooth-pairing.c
 *
 * turtle-shell: see cc-bluetooth-pairing.h. The rules for PINs and services
 * are those of gnome-bluetooth's bluetooth-settings-widget.c, Copyright (C)
 * 2013 Bastien Nocera <hadess@hadess.net>.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-bluetooth-pairing.h"

#include <glib/gi18n.h>

#include "cc-bluetooth-pair-dialog.h"
#include "cc-bluetooth-pin.h"

#define AGENT_PATH "/org/gnome/bluetooth/settings"
#define ERROR_CANCELED "org.bluez.Error.Canceled"
#define ERROR_REJECTED "org.bluez.Error.Rejected"

struct _CcBluetoothPairing {
    GObject parent_instance;

    CcBluetoothStore *store;
    BluetoothAgent *agent;
    GtkWidget *parent;             /* weak */
    CcBluetoothPairDialog *dialog; /* weak */
    GHashTable *accepted;          /* paths the user let pair, until they have */
};

G_DEFINE_FINAL_TYPE (CcBluetoothPairing, cc_bluetooth_pairing, G_TYPE_OBJECT)

static void
on_dialog_closed (CcBluetoothPairing *self, CcBluetoothPairDialog *dialog)
{
    if (self->dialog == dialog)
        g_clear_weak_pointer (&self->dialog);
}

static CcBluetoothPairDialog *
get_dialog (CcBluetoothPairing *self, gboolean search)
{
    CcBluetoothPairDialog *dialog = self->dialog;

    if (dialog != NULL)
        return dialog;
    dialog = cc_bluetooth_pair_dialog_new (self->store, search);
    g_set_weak_pointer (&self->dialog, dialog);
    g_signal_connect_object (dialog, "closed", G_CALLBACK (on_dialog_closed), self, G_CONNECT_SWAPPED);
    adw_dialog_present (ADW_DIALOG (dialog), self->parent);
    return dialog;
}

/* Whether the user is pairing the device, rather than the device asking. */
static gboolean
is_ours (CcBluetoothPairing *self, const char *path)
{
    return self->dialog != NULL && cc_bluetooth_pair_dialog_is_pairing (self->dialog, path);
}

/* A device that pairs may connect by itself from then on, until that's turned
 * off on its page. Not before it has paired: BlueZ keeps trusted devices. */
static void
trust_accepted (CcBluetoothPairing *self)
{
    GHashTableIter iter;
    const char *path;

    g_hash_table_iter_init (&iter, self->accepted);
    while (g_hash_table_iter_next (&iter, (gpointer *) &path, NULL)) {
        g_autoptr(BluetoothDevice) device = cc_bluetooth_store_dup_device (self->store, path);
        gboolean paired = FALSE;

        if (device != NULL)
            g_object_get (device, "paired", &paired, NULL);
        if (!paired)
            continue;
        bluetooth_client_set_trusted (cc_bluetooth_store_get_client (self->store), path, TRUE);
        g_hash_table_iter_remove (&iter);
    }
}

/* ---- answers ------------------------------------------------------------- */

typedef struct {
    CcBluetoothPairing *self;
    GDBusMethodInvocation *invocation;
    char *path;
    char *pin;       /* answered as it is when there's no entry */
    char *show_body; /* then shows the PIN, to enter on the device */
    gboolean wants_pin;
    gboolean trust;
} Question;

static Question *
question_new (CcBluetoothPairing *self, GDBusMethodInvocation *invocation, const char *path)
{
    Question *question = g_new0 (Question, 1);

    question->self = g_object_ref (self);
    question->invocation = invocation;
    question->path = g_strdup (path);
    return question;
}

static void
on_answer (gboolean accepted, const char *text, gpointer data)
{
    Question *question = data;
    CcBluetoothPairing *self = question->self;
    const char *pin = text != NULL ? text : question->pin;

    if (!accepted) {
        g_dbus_method_invocation_return_dbus_error (question->invocation,
                                                    question->trust ? ERROR_REJECTED : ERROR_CANCELED,
                                                    "Refused in Settings");
    } else {
        if (question->trust)
            bluetooth_client_set_trusted (cc_bluetooth_store_get_client (self->store), question->path, TRUE);
        else
            g_hash_table_add (self->accepted, g_strdup (question->path));
        g_dbus_method_invocation_return_value (question->invocation,
                                               question->wants_pin ? g_variant_new ("(s)", pin) : NULL);
        if (question->show_body != NULL && self->dialog != NULL)
            cc_bluetooth_pair_dialog_show_code (self->dialog, question->path, question->show_body, pin, 0);
    }

    g_free (question->path);
    g_free (question->pin);
    g_free (question->show_body);
    g_object_unref (question->self);
    g_free (question);
}

/* ---- the agent ----------------------------------------------------------- */

static char *
get_text (GDBusProxy *device, const char *property)
{
    g_autoptr(GVariant) value = g_dbus_proxy_get_cached_property (device, property);

    return value != NULL && g_variant_is_of_type (value, G_VARIANT_TYPE_STRING) ? g_variant_dup_string (value, NULL)
                                                                                : NULL;
}

static gboolean
get_flag (GDBusProxy *device, const char *property)
{
    g_autoptr(GVariant) value = g_dbus_proxy_get_cached_property (device, property);

    return value != NULL && g_variant_is_of_type (value, G_VARIANT_TYPE_BOOLEAN) && g_variant_get_boolean (value);
}

static char *
get_name (GDBusProxy *device)
{
    char *name = get_text (device, "Alias");

    return name != NULL ? name : g_strdup (_("Unknown Device"));
}

static char *
lookup_pin (CcBluetoothPairing *self, GDBusProxy *device, guint *max_digits, gboolean *confirm)
{
    g_autofree char *address = get_text (device, "Address");
    g_autofree char *name = get_text (device, "Name");
    g_autoptr(GVariant) class = g_dbus_proxy_get_cached_property (device, "Class");
    guint type;

    if (class != NULL && g_variant_is_of_type (class, G_VARIANT_TYPE_UINT32))
        type = bluetooth_class_to_type (g_variant_get_uint32 (class));
    else
        type = cc_bluetooth_store_get_device_type (self->store, g_dbus_proxy_get_object_path (device));
    return cc_bluetooth_pin_lookup (type, address, name, max_digits, confirm);
}

/* A device from before Bluetooth 2.1 needs a PIN: one that's built into it,
 * or one to enter on both sides. */
static void
on_request_pincode (GDBusMethodInvocation *invocation, GDBusProxy *device, gpointer data)
{
    CcBluetoothPairing *self = CC_BLUETOOTH_PAIRING (data);
    const char *path = g_dbus_proxy_get_object_path (device);
    gboolean ours = is_ours (self, path);
    g_autofree char *name = get_name (device);
    g_autofree char *body = NULL;
    guint max_digits = 0;
    gboolean confirm = TRUE;
    g_autofree char *known = lookup_pin (self, device, &max_digits, &confirm);
    g_autofree char *pin = NULL;
    g_autofree char *shown = NULL;
    const char *show_body = NULL;
    Question *question;

    if (g_strcmp0 (known, "NULL") == 0) {
        g_dbus_method_invocation_return_dbus_error (invocation, ERROR_REJECTED, "This device doesn't pair");
        return;
    }
    if (g_strcmp0 (known, "KEYBOARD") == 0) {
        pin = cc_bluetooth_pin_random (max_digits);
        shown = g_strconcat (pin, "⏎", NULL);
        show_body = _("Type this code on the keyboard, then press Return");
    } else if (g_strcmp0 (known, "ICADE") == 0) {
        pin = cc_bluetooth_pin_icade (&shown);
        show_body = _("Move the joystick in these directions, then press any white button");
        confirm = FALSE;
    } else if (known != NULL) {
        pin = g_strdup (known);
    } else {
        pin = cc_bluetooth_pin_random (max_digits);
        show_body = _("Enter this PIN on the device");
        confirm = TRUE;
    }

    if (ours && (!confirm || shown != NULL)) {
        g_dbus_method_invocation_return_value (invocation, g_variant_new ("(s)", pin));
        /* A PIN that's built into the device is nothing to enter. */
        if (show_body != NULL)
            cc_bluetooth_pair_dialog_show_code (self->dialog, path, show_body, shown != NULL ? shown : pin, 0);
        return;
    }

    question = question_new (self, invocation, path);
    question->wants_pin = TRUE;
    if (ours) {
        question->show_body = known == NULL ? g_strdup (show_body) : NULL;
        body = g_strdup (known != NULL ? _("Is this the device’s PIN? It’s usually in its manual.")
                                       : _("Enter the PIN from the device’s manual, or keep this one and enter it on "
                                           "the device"));
        cc_bluetooth_pair_dialog_ask (self->dialog, path, name, body, NULL, pin, _("_Pair"), on_answer, question);
    } else if (confirm) {
        body = g_strdup (_("This device wants to pair. Enter the PIN that was entered on it."));
        cc_bluetooth_pair_dialog_ask (get_dialog (self, FALSE), path, name, body, NULL, known != NULL ? pin : "",
                                      _("_Pair"), on_answer, question);
    } else {
        question->pin = g_steal_pointer (&pin);
        question->trust = TRUE;
        /* Translators: %s is a device name like "MyPhone" */
        body = g_strdup_printf (_("%s wants to pair with this computer"), name);
        cc_bluetooth_pair_dialog_ask (get_dialog (self, FALSE), path, _("Allow Pairing?"), body, NULL, NULL,
                                      _("_Allow"), on_answer, question);
    }
}

/* Only asked for by agents that can't show a code, and this one can. */
static void
on_request_passkey (GDBusMethodInvocation *invocation, GDBusProxy *device, gpointer data)
{
    g_dbus_method_invocation_return_dbus_error (invocation, ERROR_REJECTED, "Not supported");
}

/* Called again for each digit typed on the keyboard. */
static void
on_display_passkey (GDBusMethodInvocation *invocation, GDBusProxy *device, guint passkey, guint entered, gpointer data)
{
    CcBluetoothPairing *self = CC_BLUETOOTH_PAIRING (data);
    g_autofree char *code = g_strdup_printf ("%06u⏎", passkey);

    cc_bluetooth_pair_dialog_show_code (get_dialog (self, FALSE), g_dbus_proxy_get_object_path (device),
                                        _("Type this code on the keyboard, then press Return"), code, entered);
    g_dbus_method_invocation_return_value (invocation, NULL);
}

static void
on_display_pincode (GDBusMethodInvocation *invocation, GDBusProxy *device, const char *pincode, gpointer data)
{
    CcBluetoothPairing *self = CC_BLUETOOTH_PAIRING (data);
    g_autofree char *known = lookup_pin (self, device, NULL, NULL);
    g_autofree char *code = g_strconcat (pincode, "⏎", NULL);

    if (g_strcmp0 (known, "ICADE") == 0 || g_strcmp0 (known, "NULL") == 0) {
        g_dbus_method_invocation_return_dbus_error (invocation, ERROR_REJECTED, "Not a PIN for this device");
        return;
    }
    /* With a built-in 0000, BlueZ tries that next. */
    if (g_strcmp0 (known, "0000") != 0)
        cc_bluetooth_pair_dialog_show_code (get_dialog (self, FALSE), g_dbus_proxy_get_object_path (device),
                                            _("Type this code on the keyboard, then press Return"), code, 0);
    g_dbus_method_invocation_return_value (invocation, NULL);
}

static void
on_request_confirmation (GDBusMethodInvocation *invocation, GDBusProxy *device, guint passkey, gpointer data)
{
    CcBluetoothPairing *self = CC_BLUETOOTH_PAIRING (data);
    const char *path = g_dbus_proxy_get_object_path (device);
    g_autofree char *name = get_name (device);
    g_autofree char *code = g_strdup_printf ("%06u", passkey);

    cc_bluetooth_pair_dialog_ask (get_dialog (self, FALSE), path, name,
                                  is_ours (self, path)
                                      ? _("Does this code match the one on the device?")
                                      : _("This device wants to pair. Does this code match the one on it?"),
                                  code, NULL, _("_Pair"), on_answer, question_new (self, invocation, path));
}

static void
on_request_authorization (GDBusMethodInvocation *invocation, GDBusProxy *device, gpointer data)
{
    CcBluetoothPairing *self = CC_BLUETOOTH_PAIRING (data);
    const char *path = g_dbus_proxy_get_object_path (device);
    g_autofree char *name = get_name (device);
    /* Translators: %s is a device name like "MyPhone" */
    g_autofree char *body = g_strdup_printf (_("%s wants to pair with this computer"), name);

    cc_bluetooth_pair_dialog_ask (get_dialog (self, FALSE), path, _("Allow Pairing?"), body, NULL, NULL, _("_Allow"),
                                  on_answer, question_new (self, invocation, path));
}

static void
on_authorize_service (GDBusMethodInvocation *invocation, GDBusProxy *device, const char *uuid, gpointer data)
{
    CcBluetoothPairing *self = CC_BLUETOOTH_PAIRING (data);
    const char *path = g_dbus_proxy_get_object_path (device);
    const char *service = bluetooth_uuid_to_string (uuid);
    g_autofree char *name = NULL;
    g_autofree char *body = NULL;
    Question *question;

    /* A paired device that isn't trusted has Connect Automatically off,
     * unless it's only just pairing. */
    if (get_flag (device, "Paired") && !get_flag (device, "Trusted")) {
        if (is_ours (self, path) || g_hash_table_contains (self->accepted, path))
            g_dbus_method_invocation_return_value (invocation, NULL);
        else
            g_dbus_method_invocation_return_dbus_error (invocation, ERROR_REJECTED, "Doesn't connect automatically");
        return;
    }
    /* Only mice, keyboards and the like connect without pairing. */
    if (g_strcmp0 (service, "HumanInterfaceDeviceService") != 0 && g_strcmp0 (service, "Human Interface Device") != 0) {
        g_dbus_method_invocation_return_dbus_error (invocation, ERROR_REJECTED, "Not an input device");
        return;
    }
    if (get_flag (device, "Trusted")) {
        g_dbus_method_invocation_return_value (invocation, NULL);
        return;
    }

    name = get_name (device);
    /* Translators: %s is a device name like "MyMouse" */
    body = g_strdup_printf (_("%s wants to connect to this computer"), name);
    question = question_new (self, invocation, path);
    question->trust = TRUE;
    cc_bluetooth_pair_dialog_ask (get_dialog (self, FALSE), path, _("Allow Connection?"), body, NULL, NULL,
                                  _("_Allow"), on_answer, question);
}

static gboolean
on_cancel (GDBusMethodInvocation *invocation, gpointer data)
{
    CcBluetoothPairing *self = CC_BLUETOOTH_PAIRING (data);

    if (self->dialog != NULL)
        cc_bluetooth_pair_dialog_withdraw (self->dialog);
    g_dbus_method_invocation_return_value (invocation, NULL);
    return TRUE;
}

/* -------------------------------------------------------------------------- */

static void
cc_bluetooth_pairing_dispose (GObject *object)
{
    CcBluetoothPairing *self = CC_BLUETOOTH_PAIRING (object);

    if (self->dialog != NULL)
        adw_dialog_force_close (ADW_DIALOG (self->dialog));
    g_clear_weak_pointer (&self->dialog);
    g_clear_weak_pointer (&self->parent);
    if (self->agent != NULL)
        bluetooth_agent_unregister (self->agent);
    g_clear_object (&self->agent);
    g_clear_pointer (&self->accepted, g_hash_table_unref);
    g_clear_object (&self->store);

    G_OBJECT_CLASS (cc_bluetooth_pairing_parent_class)->dispose (object);
}

static void
cc_bluetooth_pairing_class_init (CcBluetoothPairingClass *klass)
{
    G_OBJECT_CLASS (klass)->dispose = cc_bluetooth_pairing_dispose;
}

static void
cc_bluetooth_pairing_init (CcBluetoothPairing *self)
{
    self->accepted = g_hash_table_new_full (g_str_hash, g_str_equal, g_free, NULL);
    self->agent = bluetooth_agent_new (AGENT_PATH);
    bluetooth_agent_set_pincode_func (self->agent, on_request_pincode, self);
    bluetooth_agent_set_passkey_func (self->agent, on_request_passkey, self);
    bluetooth_agent_set_display_passkey_func (self->agent, on_display_passkey, self);
    bluetooth_agent_set_display_pincode_func (self->agent, on_display_pincode, self);
    bluetooth_agent_set_confirm_func (self->agent, on_request_confirmation, self);
    bluetooth_agent_set_authorize_func (self->agent, on_request_authorization, self);
    bluetooth_agent_set_authorize_service_func (self->agent, on_authorize_service, self);
    bluetooth_agent_set_cancel_func (self->agent, on_cancel, self);
    if (!bluetooth_agent_register (self->agent))
        g_clear_object (&self->agent);
}

CcBluetoothPairing *
cc_bluetooth_pairing_new (CcBluetoothStore *store, GtkWidget *parent)
{
    CcBluetoothPairing *self = g_object_new (CC_TYPE_BLUETOOTH_PAIRING, NULL);

    self->store = g_object_ref (store);
    g_signal_connect_object (store, "changed", G_CALLBACK (trust_accepted), self, G_CONNECT_SWAPPED);
    g_set_weak_pointer (&self->parent, parent);
    return self;
}

void
cc_bluetooth_pairing_open (CcBluetoothPairing *self)
{
    get_dialog (self, TRUE);
}
