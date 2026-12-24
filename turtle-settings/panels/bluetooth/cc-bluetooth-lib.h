/* cc-bluetooth-lib.h
 *
 * turtle-shell: the parts of libgnome-bluetooth-3.0 the Bluetooth page uses.
 * The library exports them (its own settings widget and GNOME Shell use
 * them), but installs no header for them.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include <gio/gio.h>

G_BEGIN_DECLS

/* bluetooth-enums.h */
typedef enum {
    BLUETOOTH_TYPE_ANY = 1 << 0,
    BLUETOOTH_TYPE_PHONE = 1 << 1,
    BLUETOOTH_TYPE_MODEM = 1 << 2,
    BLUETOOTH_TYPE_COMPUTER = 1 << 3,
    BLUETOOTH_TYPE_NETWORK = 1 << 4,
    BLUETOOTH_TYPE_HEADSET = 1 << 5,
    BLUETOOTH_TYPE_HEADPHONES = 1 << 6,
    BLUETOOTH_TYPE_OTHER_AUDIO = 1 << 7,
    BLUETOOTH_TYPE_KEYBOARD = 1 << 8,
    BLUETOOTH_TYPE_MOUSE = 1 << 9,
    BLUETOOTH_TYPE_CAMERA = 1 << 10,
    BLUETOOTH_TYPE_PRINTER = 1 << 11,
    BLUETOOTH_TYPE_JOYPAD = 1 << 12,
    BLUETOOTH_TYPE_TABLET = 1 << 13,
} BluetoothType;

#define BLUETOOTH_BATTERY_TYPE_PERCENTAGE 1

/* bluetooth-device.h */
#define BLUETOOTH_TYPE_DEVICE (bluetooth_device_get_type ())
G_DECLARE_FINAL_TYPE (BluetoothDevice, bluetooth_device, BLUETOOTH, DEVICE, GObject)

const char *bluetooth_device_get_object_path (BluetoothDevice *device);

/* bluetooth-client.h, bluetooth-client-private.h */
#define BLUETOOTH_TYPE_CLIENT (bluetooth_client_get_type ())
G_DECLARE_FINAL_TYPE (BluetoothClient, bluetooth_client, BLUETOOTH, CLIENT, GObject)

BluetoothClient *bluetooth_client_new (void);
GListStore *bluetooth_client_get_devices (BluetoothClient *client);
void bluetooth_client_connect_service (BluetoothClient *client, const char *path, gboolean connect,
                                       GCancellable *cancellable, GAsyncReadyCallback callback, gpointer user_data);
gboolean bluetooth_client_connect_service_finish (BluetoothClient *client, GAsyncResult *res, GError **error);
void bluetooth_client_setup_device (BluetoothClient *client, const char *path, gboolean pair, GCancellable *cancellable,
                                    GAsyncReadyCallback callback, gpointer user_data);
gboolean bluetooth_client_setup_device_finish (BluetoothClient *client, GAsyncResult *res, char **path, GError **error);
void bluetooth_client_cancel_setup_device (BluetoothClient *client, const char *path, GCancellable *cancellable,
                                           GAsyncReadyCallback callback, gpointer user_data);
gboolean bluetooth_client_cancel_setup_device_finish (BluetoothClient *client, GAsyncResult *res, char **path,
                                                      GError **error);
gboolean bluetooth_client_set_trusted (BluetoothClient *client, const char *device_path, gboolean trusted);

/* bluetooth-agent.h */
G_DECLARE_FINAL_TYPE (BluetoothAgent, bluetooth_agent, BLUETOOTH, AGENT, GObject)

typedef void (*BluetoothAgentPasskeyFunc) (GDBusMethodInvocation *invocation, GDBusProxy *device, gpointer data);
typedef void (*BluetoothAgentDisplayPasskeyFunc) (GDBusMethodInvocation *invocation, GDBusProxy *device, guint passkey,
                                                  guint entered, gpointer data);
typedef void (*BluetoothAgentDisplayPinCodeFunc) (GDBusMethodInvocation *invocation, GDBusProxy *device,
                                                  const char *pincode, gpointer data);
typedef void (*BluetoothAgentConfirmFunc) (GDBusMethodInvocation *invocation, GDBusProxy *device, guint passkey,
                                           gpointer data);
typedef void (*BluetoothAgentAuthorizeFunc) (GDBusMethodInvocation *invocation, GDBusProxy *device, gpointer data);
typedef void (*BluetoothAgentAuthorizeServiceFunc) (GDBusMethodInvocation *invocation, GDBusProxy *device,
                                                    const char *uuid, gpointer data);
typedef gboolean (*BluetoothAgentCancelFunc) (GDBusMethodInvocation *invocation, gpointer data);

BluetoothAgent *bluetooth_agent_new (const char *path);
gboolean bluetooth_agent_register (BluetoothAgent *agent);
gboolean bluetooth_agent_unregister (BluetoothAgent *agent);
void bluetooth_agent_set_pincode_func (BluetoothAgent *agent, BluetoothAgentPasskeyFunc func, gpointer data);
void bluetooth_agent_set_passkey_func (BluetoothAgent *agent, BluetoothAgentPasskeyFunc func, gpointer data);
void bluetooth_agent_set_display_passkey_func (BluetoothAgent *agent, BluetoothAgentDisplayPasskeyFunc func,
                                               gpointer data);
void bluetooth_agent_set_display_pincode_func (BluetoothAgent *agent, BluetoothAgentDisplayPinCodeFunc func,
                                               gpointer data);
void bluetooth_agent_set_confirm_func (BluetoothAgent *agent, BluetoothAgentConfirmFunc func, gpointer data);
void bluetooth_agent_set_authorize_func (BluetoothAgent *agent, BluetoothAgentAuthorizeFunc func, gpointer data);
void bluetooth_agent_set_authorize_service_func (BluetoothAgent *agent, BluetoothAgentAuthorizeServiceFunc func,
                                                 gpointer data);
void bluetooth_agent_set_cancel_func (BluetoothAgent *agent, BluetoothAgentCancelFunc func, gpointer data);

/* bluetooth-utils.h */
BluetoothType bluetooth_class_to_type (guint32 class);
const char *bluetooth_type_to_string (guint type);
const char *bluetooth_uuid_to_string (const char *uuid);
gboolean bluetooth_send_to_address (const char *address, const char *alias, GError **error);

G_END_DECLS
