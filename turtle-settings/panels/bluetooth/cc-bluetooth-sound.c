/* cc-bluetooth-sound.c
 *
 * turtle-shell: see cc-bluetooth-sound.h.
 *
 * A Bluetooth output or input is matched to its device by address: PipeWire
 * and PulseAudio name a Bluetooth card's streams after it
 * ("bluez_output.AA_BB_CC_DD_EE_FF.1", "bluez_sink.…").
 *
 * Bluetooth earbuds drop to call quality (both ways) while their microphone
 * is in use: letting go of it moves them back to their music profile, and
 * picking an output never takes the microphone.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-bluetooth-sound.h"

#include <gvc-mixer-control.h>
#include <string.h>

/* PA_INVALID_INDEX */
#define NO_CARD G_MAXUINT32

struct _CcBluetoothSound {
    GObject parent_instance;

    GvcMixerControl *control;
    GRegex *stream_regex;
    GRegex *call_regex;
    GHashTable *ids[CC_BLUETOOTH_SOUND_N_DIRECTIONS];  /* the mixer's device ids */
    guint last_id[CC_BLUETOOTH_SOUND_N_DIRECTIONS];    /* the last one in use that isn't Bluetooth */
    guint changed_id;
};

G_DEFINE_FINAL_TYPE (CcBluetoothSound, cc_bluetooth_sound, G_TYPE_OBJECT)

enum {
    CHANGED,
    N_SIGNALS
};

static guint signals[N_SIGNALS];

static gboolean
is_ready (CcBluetoothSound *self)
{
    return gvc_mixer_control_get_state (self->control) == GVC_STATE_READY;
}

static GvcMixerUIDevice *
lookup_device (CcBluetoothSound *self, CcBluetoothSoundDirection direction, guint id)
{
    return direction == CC_BLUETOOTH_SOUND_OUTPUT ? gvc_mixer_control_lookup_output_id (self->control, id)
                                                  : gvc_mixer_control_lookup_input_id (self->control, id);
}

/* "AA:BB:CC:DD:EE:FF", or NULL when the stream isn't a Bluetooth one's. */
static char *
address_of_stream (CcBluetoothSound *self, GvcMixerStream *stream)
{
    const char *name = gvc_mixer_stream_get_name (stream);
    g_autoptr(GMatchInfo) match = NULL;
    g_autofree char *address = NULL;

    if (name == NULL || !g_regex_match (self->stream_regex, name, 0, &match))
        return NULL;
    address = g_match_info_fetch (match, 1);
    return g_ascii_strup (g_strdelimit (address, "_", ':'), -1);
}

/* The address of the card `index` belongs to, from its streams. */
static char *
address_of_card (CcBluetoothSound *self, guint index)
{
    g_autoptr(GSList) streams = NULL;

    /* Virtual outputs have no card. */
    if (index == NO_CARD)
        return NULL;
    streams = gvc_mixer_control_get_streams (self->control);
    for (GSList *l = streams; l != NULL; l = l->next) {
        char *address;

        if (gvc_mixer_stream_get_card_index (l->data) != index)
            continue;
        address = address_of_stream (self, l->data);
        if (address != NULL)
            return address;
    }
    return NULL;
}

static char *
address_of_device (CcBluetoothSound *self, GvcMixerUIDevice *device)
{
    GvcMixerStream *stream = gvc_mixer_control_get_stream_from_device (self->control, device);
    const char *origin = gvc_mixer_ui_device_get_origin (device);
    g_autoptr(GSList) cards = NULL;

    if (stream != NULL) {
        char *address = address_of_stream (self, stream);

        if (address == NULL)
            address = address_of_card (self, gvc_mixer_stream_get_card_index (stream));
        if (address != NULL)
            return address;
    }

    /* Not playing or recording now (a headset's microphone while the music
     * plays in high quality): its card, by name, has other streams. */
    if (origin == NULL || *origin == '\0')
        return NULL;
    cards = gvc_mixer_control_get_cards (self->control);
    for (GSList *l = cards; l != NULL; l = l->next) {
        if (g_strcmp0 (gvc_mixer_card_get_name (l->data), origin) == 0)
            return address_of_card (self, gvc_mixer_card_get_index (l->data));
    }
    return NULL;
}

static gboolean
belongs_to (CcBluetoothSound *self, GvcMixerUIDevice *device, const char *address)
{
    g_autofree char *device_address = address_of_device (self, device);

    return device_address != NULL && g_ascii_strcasecmp (device_address, address) == 0;
}

/* A Bluetooth device's output (or input); with several (headphones and
 * headset), the one that isn't for calls. */
static GvcMixerUIDevice *
find_device (CcBluetoothSound *self, CcBluetoothSoundDirection direction, const char *address)
{
    GvcMixerUIDevice *found = NULL;
    GHashTableIter iter;
    gpointer id;

    if (address == NULL || !is_ready (self))
        return NULL;
    g_hash_table_iter_init (&iter, self->ids[direction]);
    while (g_hash_table_iter_next (&iter, &id, NULL)) {
        GvcMixerUIDevice *device = lookup_device (self, direction, GPOINTER_TO_UINT (id));
        g_autofree char *text = NULL;

        if (device == NULL || !belongs_to (self, device, address))
            continue;
        text = g_strdup_printf ("%s %s", gvc_mixer_ui_device_get_port (device), gvc_mixer_ui_device_get_description (device));
        if (!g_regex_match (self->call_regex, text, 0, NULL))
            return device;
        if (found == NULL)
            found = device;
    }
    return found;
}

static GvcMixerUIDevice *
get_active (CcBluetoothSound *self, CcBluetoothSoundDirection direction)
{
    GvcMixerStream *stream;

    if (!is_ready (self))
        return NULL;
    stream = direction == CC_BLUETOOTH_SOUND_OUTPUT ? gvc_mixer_control_get_default_sink (self->control)
                                                    : gvc_mixer_control_get_default_source (self->control);
    return stream != NULL ? gvc_mixer_control_lookup_device_from_stream (self->control, stream) : NULL;
}

/* Where to go back to: the last one in use that isn't Bluetooth, or the
 * first there is. */
static GvcMixerUIDevice *
get_fallback (CcBluetoothSound *self, CcBluetoothSoundDirection direction)
{
    GvcMixerUIDevice *first = NULL;
    GHashTableIter iter;
    gpointer id;

    if (!is_ready (self))
        return NULL;
    g_hash_table_iter_init (&iter, self->ids[direction]);
    while (g_hash_table_iter_next (&iter, &id, NULL)) {
        GvcMixerUIDevice *device = lookup_device (self, direction, GPOINTER_TO_UINT (id));
        g_autofree char *address = device != NULL ? address_of_device (self, device) : NULL;

        if (device == NULL || address != NULL)
            continue;
        if (GPOINTER_TO_UINT (id) == self->last_id[direction])
            return device;
        if (first == NULL || gvc_mixer_ui_device_get_id (device) < gvc_mixer_ui_device_get_id (first))
            first = device;
    }
    return first;
}

static gboolean
emit_changed (gpointer data)
{
    CcBluetoothSound *self = CC_BLUETOOTH_SOUND (data);

    self->changed_id = 0;
    for (int direction = 0; direction < CC_BLUETOOTH_SOUND_N_DIRECTIONS; direction++) {
        GvcMixerUIDevice *active = get_active (self, direction);
        g_autofree char *address = active != NULL ? address_of_device (self, active) : NULL;

        if (active != NULL && address == NULL)
            self->last_id[direction] = gvc_mixer_ui_device_get_id (active);
    }
    g_signal_emit (self, signals[CHANGED], 0);
    return G_SOURCE_REMOVE;
}

static void
queue_changed (CcBluetoothSound *self)
{
    if (self->changed_id == 0)
        self->changed_id = g_idle_add (emit_changed, self);
}

static void
on_output_added (CcBluetoothSound *self, guint id)
{
    g_hash_table_add (self->ids[CC_BLUETOOTH_SOUND_OUTPUT], GUINT_TO_POINTER (id));
    queue_changed (self);
}

static void
on_output_removed (CcBluetoothSound *self, guint id)
{
    g_hash_table_remove (self->ids[CC_BLUETOOTH_SOUND_OUTPUT], GUINT_TO_POINTER (id));
    queue_changed (self);
}

static void
on_input_added (CcBluetoothSound *self, guint id)
{
    g_hash_table_add (self->ids[CC_BLUETOOTH_SOUND_INPUT], GUINT_TO_POINTER (id));
    queue_changed (self);
}

static void
on_input_removed (CcBluetoothSound *self, guint id)
{
    g_hash_table_remove (self->ids[CC_BLUETOOTH_SOUND_INPUT], GUINT_TO_POINTER (id));
    queue_changed (self);
}

/* Moves the earbuds back to their best (music) profile: the mixer keeps the
 * call profile it switched to for the microphone. */
static void
restore_quality (CcBluetoothSound *self, const char *address)
{
    GvcMixerUIDevice *device = find_device (self, CC_BLUETOOTH_SOUND_OUTPUT, address);

    if (device == NULL)
        return;
    for (GList *l = gvc_mixer_ui_device_get_supported_profiles (device); l != NULL; l = l->next) {
        GvcMixerCardProfile *profile = l->data;
        g_autofree char *name = profile->profile != NULL ? g_ascii_strdown (profile->profile, -1) : NULL;

        if (name != NULL && strstr (name, "a2dp") != NULL) {
            gvc_mixer_control_change_profile_on_selected_device (self->control, device, profile->profile);
            return;
        }
    }
}

static void
cc_bluetooth_sound_dispose (GObject *object)
{
    CcBluetoothSound *self = CC_BLUETOOTH_SOUND (object);

    g_clear_handle_id (&self->changed_id, g_source_remove);
    if (self->control != NULL) {
        g_signal_handlers_disconnect_by_data (self->control, self);
        gvc_mixer_control_close (self->control);
    }
    g_clear_object (&self->control);
    for (int direction = 0; direction < CC_BLUETOOTH_SOUND_N_DIRECTIONS; direction++)
        g_clear_pointer (&self->ids[direction], g_hash_table_unref);
    g_clear_pointer (&self->stream_regex, g_regex_unref);
    g_clear_pointer (&self->call_regex, g_regex_unref);

    G_OBJECT_CLASS (cc_bluetooth_sound_parent_class)->dispose (object);
}

static void
cc_bluetooth_sound_class_init (CcBluetoothSoundClass *klass)
{
    G_OBJECT_CLASS (klass)->dispose = cc_bluetooth_sound_dispose;

    signals[CHANGED] = g_signal_new ("changed", G_TYPE_FROM_CLASS (klass), G_SIGNAL_RUN_LAST, 0, NULL, NULL, NULL,
                                     G_TYPE_NONE, 0);
}

static void
cc_bluetooth_sound_init (CcBluetoothSound *self)
{
    static const char *const events[] = {
        "state-changed", "active-output-update", "active-input-update", "stream-added",
        "stream-removed", "card-added", "card-removed",
    };

    self->stream_regex = g_regex_new ("^bluez_(?:output|input|sink|source)\\.([0-9a-f]{2}(?:[_:][0-9a-f]{2}){5})",
                                      G_REGEX_CASELESS, 0, NULL);
    self->call_regex = g_regex_new ("head-?set|hands-?free|hfp|hsp", G_REGEX_CASELESS, 0, NULL);
    for (int direction = 0; direction < CC_BLUETOOTH_SOUND_N_DIRECTIONS; direction++)
        self->ids[direction] = g_hash_table_new (NULL, NULL);

    self->control = gvc_mixer_control_new ("GNOME Settings");
    for (guint i = 0; i < G_N_ELEMENTS (events); i++)
        g_signal_connect_swapped (self->control, events[i], G_CALLBACK (queue_changed), self);
    g_signal_connect_swapped (self->control, "output-added", G_CALLBACK (on_output_added), self);
    g_signal_connect_swapped (self->control, "output-removed", G_CALLBACK (on_output_removed), self);
    g_signal_connect_swapped (self->control, "input-added", G_CALLBACK (on_input_added), self);
    g_signal_connect_swapped (self->control, "input-removed", G_CALLBACK (on_input_removed), self);
    gvc_mixer_control_open (self->control);
}

CcBluetoothSound *
cc_bluetooth_sound_new (void)
{
    return g_object_new (CC_TYPE_BLUETOOTH_SOUND, NULL);
}

gboolean
cc_bluetooth_sound_has (CcBluetoothSound *self, CcBluetoothSoundDirection direction, const char *address)
{
    return find_device (self, direction, address) != NULL;
}

gboolean
cc_bluetooth_sound_is_active (CcBluetoothSound *self, CcBluetoothSoundDirection direction, const char *address)
{
    GvcMixerUIDevice *active = get_active (self, direction);

    return active != NULL && address != NULL && belongs_to (self, active, address);
}

char *
cc_bluetooth_sound_get_active_name (CcBluetoothSound *self, CcBluetoothSoundDirection direction)
{
    GvcMixerUIDevice *active = get_active (self, direction);
    const char *name = active != NULL ? gvc_mixer_ui_device_get_description (active) : NULL;

    if (active != NULL && (name == NULL || *name == '\0'))
        name = gvc_mixer_ui_device_get_origin (active);
    return name != NULL && *name != '\0' ? g_strdup (name) : NULL;
}

gboolean
cc_bluetooth_sound_can_leave (CcBluetoothSound *self, CcBluetoothSoundDirection direction)
{
    return get_fallback (self, direction) != NULL;
}

void
cc_bluetooth_sound_set_active (CcBluetoothSound         *self,
                               CcBluetoothSoundDirection direction,
                               const char               *address,
                               gboolean                  active)
{
    GvcMixerUIDevice *device = active ? find_device (self, direction, address) : get_fallback (self, direction);

    if (device == NULL || active == cc_bluetooth_sound_is_active (self, direction, address))
        return;
    if (direction == CC_BLUETOOTH_SOUND_OUTPUT)
        gvc_mixer_control_change_output (self->control, device);
    else
        gvc_mixer_control_change_input (self->control, device);
    if (direction == CC_BLUETOOTH_SOUND_INPUT && !active)
        restore_quality (self, address);
}
