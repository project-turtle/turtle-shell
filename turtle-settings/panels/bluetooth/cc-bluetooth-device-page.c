/* cc-bluetooth-device-page.c
 *
 * turtle-shell: see cc-bluetooth-device-page.h.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-bluetooth-device-page.h"

#include <glib/gi18n.h>
#include <math.h>
#include <stdlib.h>

#include "cc-bluetooth-device-row.h"
#include "cc-bluetooth-ring.h"
#include "cc-turtle-rows.h"

/* How long a change the user made may take to show in what the device (or the
 * sound server) says, before the page goes back to that. */
#define SETTLE_MS 3000
/* How long after its last change a slider counts as let go. */
#define SLIDER_MS 400

#define ICON_COLUMNS 8

/* As in the shell's store.js (PICKABLE_ICONS); names for screen readers. */
static const struct {
    const char *icon;
    const char *name;
} pickable_icons[] = {
    { "bbm-earbuds-symbolic", N_("Earbuds") },
    { "bbm-earbuds-stem-symbolic", N_("Earbuds with Stems") },
    { "bbm-earbuds-stem2-symbolic", N_("Earbuds with Short Stems") },
    { "bbm-earbuds-bean-symbolic", N_("Bean Earbuds") },
    { "bbm-earbuds-wingtip-symbolic", N_("Earbuds with Wing Tips") },
    { "bbm-earbuds-neckband-symbolic", N_("Neckband") },
    { "bbm-headphone1-symbolic", N_("Large Headphones") },
    { "bbm-audio-headphones-symbolic", N_("Headphones") },
    { "bbm-audio-headset-symbolic", N_("Headset") },
    { "bbm-audio-speakers-symbolic", N_("Speaker") },
    { "bbm-audio-speakers2-symbolic", N_("Portable Speaker") },
    { "bbm-input-keyboard-symbolic", N_("Keyboard") },
    { "bbm-input-mouse-symbolic", N_("Mouse") },
    { "bbm-input-gaming-symbolic", N_("Game Controller") },
    { "bbm-input-tablet-symbolic", N_("Drawing Tablet") },
    { "bbm-input-microphone-symbolic", N_("Microphone") },
    { "bbm-phone-symbolic", N_("Phone") },
    { "bbm-wearable-symbolic", N_("Watch") },
    { "bbm-computer-symbolic", N_("Computer") },
    { "bbm-video-display-symbolic", N_("Display") },
    { "bbm-multimedia-player-symbolic", N_("Music Player") },
    { "bbm-camera-photo-symbolic", N_("Camera") },
    { "bbm-printer-symbolic", N_("Printer") },
};

typedef struct {
    GtkWidget *row;
    gboolean wanted;
    gint64 wanted_until; /* monotonic time, 0 for no change under way */
} SoundSwitch;

struct _CcBluetoothDevicePage {
    AdwNavigationPage parent_instance;

    CcBluetoothStore *store;
    char *path;
    gboolean syncing;
    guint settle_id;

    GtkWidget *badge;
    GtkWidget *name_label;
    GtkWidget *state_label;
    GtkWidget *batteries;
    GtkWidget *connect_button;

    GtkWidget *sound_group;
    SoundSwitch sound[CC_BLUETOOTH_SOUND_N_DIRECTIONS];

    GtkWidget *listening_group;
    GPtrArray *listening_rows;
    char *listening_key; /* what the group was built for */
    GtkWidget *slider;
    int slider_id;
    guint slider_timeout_id;

    GtkWidget *custom_group;
    GtkWidget *reset_button;
    GtkWidget *name_row;
    char *shown_name;
    GtkWidget *icon_flow;
    GtkWidget *auto_icon;

    GtkWidget *type_row;
    GtkWidget *address_row;
    GtkWidget *mouse_row;
    GtkWidget *keyboard_row;
    GtkWidget *send_row;
};

G_DEFINE_FINAL_TYPE (CcBluetoothDevicePage, cc_bluetooth_device_page, ADW_TYPE_NAVIGATION_PAGE)

enum {
    GONE,
    OPEN_PANEL,
    N_SIGNALS
};

static guint signals[N_SIGNALS];

static void sync_page (CcBluetoothDevicePage *self);

static CcBudsLink *
get_budslink (CcBluetoothDevicePage *self)
{
    return cc_bluetooth_store_get_budslink (self->store);
}

static gboolean
on_settled (gpointer data)
{
    CcBluetoothDevicePage *self = CC_BLUETOOTH_DEVICE_PAGE (data);

    self->settle_id = 0;
    sync_page (self);
    return G_SOURCE_REMOVE;
}

/* Shows what's really set again, should a change not have worked. */
static void
queue_settle (CcBluetoothDevicePage *self)
{
    g_clear_handle_id (&self->settle_id, g_source_remove);
    self->settle_id = g_timeout_add (SETTLE_MS + 50, on_settled, self);
}

static void
set_accessible_label (GtkWidget *widget, const char *label)
{
    gtk_accessible_update_property (GTK_ACCESSIBLE (widget), GTK_ACCESSIBLE_PROPERTY_LABEL, label, -1);
}

/* ---- the head ------------------------------------------------------------ */

static void
on_connect_clicked (CcBluetoothDevicePage *self)
{
    cc_bluetooth_store_set_connected (self->store, self->path,
                                      !cc_bluetooth_store_is_connected (self->store, self->path));
}

static const char *
battery_name (CcBtBatteryKind kind)
{
    switch (kind) {
    case CC_BT_BATTERY_LEFT:
        return _("Left Earbud");
    case CC_BT_BATTERY_RIGHT:
        return _("Right Earbud");
    case CC_BT_BATTERY_CASE:
        return _("Case");
    case CC_BT_BATTERY_SINGLE:
    default:
        return _("Battery");
    }
}

/* Rings only for several batteries: a single level is in the text above. */
static void
sync_batteries (CcBluetoothDevicePage *self)
{
    g_autoptr(GPtrArray) batteries = cc_bluetooth_store_get_batteries (self->store, self->path);
    GtkWidget *cell = gtk_widget_get_first_child (self->batteries);

    gtk_widget_set_visible (self->batteries, batteries->len > 1);
    for (guint i = 0; i < batteries->len; i++) {
        CcBtBattery *battery = g_ptr_array_index (batteries, i);
        g_autofree char *level = g_strdup_printf (_("%d%%"), battery->level);
        g_autofree char *tooltip = NULL;
        g_autofree char *label = NULL;

        if (cell == NULL) {
            GtkWidget *text = gtk_label_new (NULL);

            cell = gtk_box_new (GTK_ORIENTATION_VERTICAL, 6);
            gtk_widget_add_css_class (text, "heading");
            gtk_widget_add_css_class (text, "numeric");
            gtk_box_append (GTK_BOX (cell), cc_bluetooth_ring_new ());
            gtk_box_append (GTK_BOX (cell), text);
            gtk_box_append (GTK_BOX (self->batteries), cell);
        }
        cc_bluetooth_ring_set (CC_BLUETOOTH_RING (gtk_widget_get_first_child (cell)), battery->icon, battery->level,
                               battery->charging);
        gtk_label_set_label (GTK_LABEL (gtk_widget_get_last_child (cell)), level);
        /* Translators: a battery's tooltip, e.g. "Case · Charging" */
        tooltip = battery->charging ? g_strdup_printf (_("%s · Charging"), battery_name (battery->kind))
                                    : g_strdup (battery_name (battery->kind));
        gtk_widget_set_tooltip_text (cell, tooltip);
        label = g_strdup_printf ("%s %s", tooltip, level);
        set_accessible_label (cell, label);
        cell = gtk_widget_get_next_sibling (cell);
    }
    while (cell != NULL) {
        GtkWidget *next = gtk_widget_get_next_sibling (cell);

        gtk_box_remove (GTK_BOX (self->batteries), cell);
        cell = next;
    }
}

static void
sync_head (CcBluetoothDevicePage *self)
{
    gboolean connected = cc_bluetooth_store_is_connected (self->store, self->path);
    gboolean busy = cc_bluetooth_store_is_busy (self->store, self->path);
    g_autofree char *name = cc_bluetooth_store_get_name (self->store, self->path);
    g_autofree char *icon = cc_bluetooth_store_get_icon (self->store, self->path);
    g_autofree char *state = cc_bluetooth_describe_state (self->store, self->path);
    g_autoptr(GPtrArray) batteries = cc_bluetooth_store_get_batteries (self->store, self->path);
    gboolean low = FALSE;

    adw_navigation_page_set_title (ADW_NAVIGATION_PAGE (self), name);
    gtk_label_set_label (GTK_LABEL (self->name_label), name);
    gtk_image_set_from_icon_name (GTK_IMAGE (self->badge), icon);
    if (connected)
        gtk_widget_add_css_class (self->badge, "on");
    else
        gtk_widget_remove_css_class (self->badge, "on");

    gtk_widget_add_css_class (self->state_label, "dimmed");
    /* The rings below say the levels already. */
    if (state == NULL)
        gtk_label_set_label (GTK_LABEL (self->state_label), _("Not connected"));
    else if (connected && !busy && batteries->len > 1)
        gtk_label_set_label (GTK_LABEL (self->state_label), _("Connected"));
    else {
        g_autofree char *battery = cc_bluetooth_store_get_battery_text (self->store, self->path, &low);

        /* A low battery's color needs more contrast. */
        if (battery != NULL && low)
            gtk_widget_remove_css_class (self->state_label, "dimmed");
        gtk_label_set_markup (GTK_LABEL (self->state_label), state);
    }
    sync_batteries (self);

    gtk_button_set_label (GTK_BUTTON (self->connect_button), connected ? _("Disconnect") : _("Connect"));
    gtk_widget_set_sensitive (self->connect_button, !busy);
    gtk_widget_set_visible (self->connect_button,
                            connected || cc_bluetooth_store_is_connectable (self->store, self->path));
}

static GtkWidget *
create_head (CcBluetoothDevicePage *self)
{
    GtkWidget *group = adw_preferences_group_new ();
    GtkWidget *box = gtk_box_new (GTK_ORIENTATION_VERTICAL, 0);

    self->badge = gtk_image_new ();
    gtk_widget_set_halign (self->badge, GTK_ALIGN_CENTER);
    gtk_widget_add_css_class (self->badge, "turtle-bt-badge");
    gtk_widget_add_css_class (self->badge, "large");
    gtk_accessible_update_state (GTK_ACCESSIBLE (self->badge), GTK_ACCESSIBLE_STATE_HIDDEN, TRUE, -1);
    gtk_box_append (GTK_BOX (box), self->badge);

    self->name_label = gtk_label_new (NULL);
    gtk_label_set_wrap (GTK_LABEL (self->name_label), TRUE);
    gtk_label_set_wrap_mode (GTK_LABEL (self->name_label), PANGO_WRAP_WORD_CHAR);
    gtk_label_set_justify (GTK_LABEL (self->name_label), GTK_JUSTIFY_CENTER);
    gtk_widget_set_margin_top (self->name_label, 12);
    gtk_widget_add_css_class (self->name_label, "title-2");
    gtk_box_append (GTK_BOX (box), self->name_label);

    self->state_label = gtk_label_new (NULL);
    gtk_widget_set_margin_top (self->state_label, 3);
    gtk_widget_add_css_class (self->state_label, "dimmed");
    gtk_box_append (GTK_BOX (box), self->state_label);

    self->batteries = gtk_box_new (GTK_ORIENTATION_HORIZONTAL, 24);
    gtk_box_set_homogeneous (GTK_BOX (self->batteries), TRUE);
    gtk_widget_set_halign (self->batteries, GTK_ALIGN_CENTER);
    gtk_widget_set_margin_top (self->batteries, 18);
    gtk_box_append (GTK_BOX (box), self->batteries);

    self->connect_button = gtk_button_new ();
    gtk_widget_set_halign (self->connect_button, GTK_ALIGN_CENTER);
    gtk_widget_set_margin_top (self->connect_button, 18);
    gtk_widget_add_css_class (self->connect_button, "pill");
    g_signal_connect_swapped (self->connect_button, "clicked", G_CALLBACK (on_connect_clicked), self);
    gtk_box_append (GTK_BOX (box), self->connect_button);

    adw_preferences_group_add (ADW_PREFERENCES_GROUP (group), box);
    return group;
}

/* ---- sound --------------------------------------------------------------- */

static void
on_sound_switched (CcBluetoothDevicePage *self, GParamSpec *pspec, GtkWidget *row)
{
    CcBluetoothSoundDirection direction = row == self->sound[CC_BLUETOOTH_SOUND_OUTPUT].row ? CC_BLUETOOTH_SOUND_OUTPUT
                                                                                            : CC_BLUETOOTH_SOUND_INPUT;
    g_autofree char *address = NULL;

    if (self->syncing)
        return;
    address = cc_bluetooth_store_get_address (self->store, self->path);
    self->sound[direction].wanted = adw_switch_row_get_active (ADW_SWITCH_ROW (row));
    self->sound[direction].wanted_until = g_get_monotonic_time () + SETTLE_MS * 1000;
    cc_bluetooth_sound_set_active (cc_bluetooth_store_get_sound (self->store), direction, address,
                                   self->sound[direction].wanted);
    queue_settle (self);
}

static void
sync_sound (CcBluetoothDevicePage *self)
{
    CcBluetoothSound *sound = cc_bluetooth_store_get_sound (self->store);
    gboolean connected = cc_bluetooth_store_is_connected (self->store, self->path);
    g_autofree char *address = cc_bluetooth_store_get_address (self->store, self->path);
    gboolean any = FALSE;

    for (int direction = 0; direction < CC_BLUETOOTH_SOUND_N_DIRECTIONS; direction++) {
        SoundSwitch *item = &self->sound[direction];
        gboolean active = cc_bluetooth_sound_is_active (sound, direction, address);
        gboolean has = connected && cc_bluetooth_sound_has (sound, direction, address);
        g_autofree char *name = active ? NULL : cc_bluetooth_sound_get_active_name (sound, direction);
        g_autofree char *subtitle = NULL;

        if (item->wanted_until != 0 && active != item->wanted && g_get_monotonic_time () < item->wanted_until) {
            /* Switching the microphone on or off takes the earbuds a moment,
             * and their output goes away meanwhile. */
            any = TRUE;
            continue;
        }
        item->wanted_until = 0;

        any = any || has;
        gtk_widget_set_visible (item->row, has);
        adw_switch_row_set_active (ADW_SWITCH_ROW (item->row), active);
        gtk_widget_set_sensitive (item->row, !active || cc_bluetooth_sound_can_leave (sound, direction));
        if (direction == CC_BLUETOOTH_SOUND_OUTPUT) {
            if (active)
                subtitle = g_strdup (_("Playing here now"));
            else if (name != NULL)
                /* Translators: %s is a sound output like "Speakers" */
                subtitle = g_strdup_printf (_("Playing on %s"), name);
        } else {
            if (active)
                subtitle = g_strdup (_("Lowers sound quality"));
            else if (name != NULL)
                /* Translators: %s is a microphone like "Internal Microphone" */
                subtitle = g_strdup_printf (_("Using %s"), name);
        }
        adw_action_row_set_subtitle (ADW_ACTION_ROW (item->row), subtitle != NULL ? subtitle : "");
    }
    gtk_widget_set_visible (self->sound_group, any);
}

static GtkWidget *
create_sound_row (CcBluetoothDevicePage *self, const char *title, const char *icon)
{
    GtkWidget *row = adw_switch_row_new ();

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    /* The subtitle has names of sound devices. */
    adw_preferences_row_set_use_markup (ADW_PREFERENCES_ROW (row), FALSE);
    adw_action_row_add_prefix (ADW_ACTION_ROW (row), gtk_image_new_from_icon_name (icon));
    g_signal_connect_object (row, "notify::active", G_CALLBACK (on_sound_switched), self, G_CONNECT_SWAPPED);
    return row;
}

static GtkWidget *
create_sound_group (CcBluetoothDevicePage *self)
{
    GtkWidget *group = adw_preferences_group_new ();

    adw_preferences_group_set_title (ADW_PREFERENCES_GROUP (group), _("Sound"));
    self->sound[CC_BLUETOOTH_SOUND_OUTPUT].row = create_sound_row (self, _("Play Sound Here"),
                                                                   "audio-volume-high-symbolic");
    self->sound[CC_BLUETOOTH_SOUND_INPUT].row = create_sound_row (self, _("Use Microphone"),
                                                                  "audio-input-microphone-symbolic");
    for (int direction = 0; direction < CC_BLUETOOTH_SOUND_N_DIRECTIONS; direction++)
        adw_preferences_group_add (ADW_PREFERENCES_GROUP (group), self->sound[direction].row);
    return group;
}

/* ---- BudsLink's controls ------------------------------------------------- */

/* With three choices or more, only the chosen one shows its name. */
static void
sync_segment_labels (AdwToggleGroup *group)
{
    guint n = adw_toggle_group_get_n_toggles (group);

    if (!g_object_get_data (G_OBJECT (group), "compact"))
        return;
    for (guint i = 0; i < n; i++) {
        AdwToggle *toggle = adw_toggle_group_get_toggle (group, i);
        const char *name = g_object_get_data (G_OBJECT (toggle), "name");

        adw_toggle_set_label (toggle, i == adw_toggle_group_get_active (group) ? name : NULL);
    }
}

static void
on_segment_chosen (CcBluetoothDevicePage *self, GParamSpec *pspec, AdwToggleGroup *group)
{
    const char *name = adw_toggle_group_get_active_name (group);
    int id = GPOINTER_TO_INT (g_object_get_data (G_OBJECT (group), "id"));
    int index = name != NULL ? atoi (name) : 0;

    sync_segment_labels (group);
    if (self->syncing || index == 0)
        return;
    if (g_object_get_data (G_OBJECT (group), "radio"))
        cc_budslink_set_radio (get_budslink (self), self->path, id, index);
    else
        cc_budslink_set_toggle (get_budslink (self), self->path, id, index);
    queue_settle (self);
}

static GtkWidget *
create_segment_row (CcBluetoothDevicePage *self, const char *title, int id, gboolean radio, GPtrArray *choices)
{
    GtkWidget *row = adw_preferences_row_new ();
    GtkWidget *box = gtk_box_new (GTK_ORIENTATION_VERTICAL, 9);
    GtkWidget *group = adw_toggle_group_new ();
    gboolean compact = choices->len >= 3;

    for (guint i = 0; i < choices->len; i++) {
        CcBudsLinkChoice *choice = g_ptr_array_index (choices, i);

        compact = compact && choice->icon != NULL;
    }
    g_object_set_data (G_OBJECT (group), "id", GINT_TO_POINTER (id));
    g_object_set_data (G_OBJECT (group), "radio", GINT_TO_POINTER (radio));
    g_object_set_data (G_OBJECT (group), "compact", GINT_TO_POINTER (compact));
    adw_toggle_group_set_homogeneous (ADW_TOGGLE_GROUP (group), !compact);
    for (guint i = 0; i < choices->len; i++) {
        CcBudsLinkChoice *choice = g_ptr_array_index (choices, i);
        g_autofree char *name = g_strdup_printf ("%d", choice->index);
        AdwToggle *toggle = adw_toggle_new ();

        adw_toggle_set_name (toggle, name);
        if (choice->icon != NULL)
            adw_toggle_set_icon_name (toggle, choice->icon);
        adw_toggle_set_use_underline (toggle, FALSE);
        if (compact)
            adw_toggle_set_tooltip (toggle, choice->name);
        else
            adw_toggle_set_label (toggle, choice->name);
        g_object_set_data_full (G_OBJECT (toggle), "name", g_strdup (choice->name), g_free);
        adw_toggle_group_add (ADW_TOGGLE_GROUP (group), toggle);
    }
    set_accessible_label (group, title);
    g_signal_connect_object (group, "notify::active", G_CALLBACK (on_segment_chosen), self, G_CONNECT_SWAPPED);

    gtk_widget_set_margin_top (box, 12);
    gtk_widget_set_margin_bottom (box, 12);
    gtk_widget_set_margin_start (box, 12);
    gtk_widget_set_margin_end (box, 12);
    if (title != NULL && *title != '\0') {
        GtkWidget *label = gtk_label_new (title);

        gtk_label_set_xalign (GTK_LABEL (label), 0);
        gtk_label_set_ellipsize (GTK_LABEL (label), PANGO_ELLIPSIZE_END);
        gtk_box_append (GTK_BOX (box), label);
        adw_preferences_row_set_use_markup (ADW_PREFERENCES_ROW (row), FALSE);
        adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    }
    gtk_box_append (GTK_BOX (box), group);
    gtk_list_box_row_set_child (GTK_LIST_BOX_ROW (row), box);
    gtk_list_box_row_set_activatable (GTK_LIST_BOX_ROW (row), FALSE);
    gtk_widget_set_focusable (row, FALSE);
    g_object_set_data (G_OBJECT (row), "segments", group);
    return row;
}

static gboolean
on_slider_let_go (gpointer data)
{
    CcBluetoothDevicePage *self = CC_BLUETOOTH_DEVICE_PAGE (data);

    self->slider_timeout_id = 0;
    cc_budslink_set_slider_dragging (get_budslink (self), self->path, self->slider_id, FALSE);
    if (self->slider != NULL)
        cc_budslink_set_slider (get_budslink (self), self->path, self->slider_id,
                                (int) round (gtk_range_get_value (GTK_RANGE (self->slider))));
    queue_settle (self);
    return G_SOURCE_REMOVE;
}

static void
on_slider_changed (CcBluetoothDevicePage *self, GtkRange *range)
{
    if (self->syncing)
        return;
    if (self->slider_timeout_id == 0)
        cc_budslink_set_slider_dragging (get_budslink (self), self->path, self->slider_id, TRUE);
    g_clear_handle_id (&self->slider_timeout_id, g_source_remove);
    self->slider_timeout_id = g_timeout_add (SLIDER_MS, on_slider_let_go, self);
    cc_budslink_set_slider (get_budslink (self), self->path, self->slider_id, (int) round (gtk_range_get_value (range)));
}

static char *
format_percent (GtkScale *scale, double value, gpointer user_data)
{
    /* Translators: a level in percent. */
    return g_strdup_printf (_("%d%%"), (int) round (value));
}

static GtkWidget *
create_slider_row (CcBluetoothDevicePage *self, CcBudsLinkBox *box)
{
    GtkWidget *row = adw_action_row_new ();
    const char *title = box->title != NULL && *box->title != '\0' ? box->title : _("Level");

    adw_preferences_row_set_use_markup (ADW_PREFERENCES_ROW (row), FALSE);
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    self->slider_id = box->id;
    self->slider = gtk_scale_new_with_range (GTK_ORIENTATION_HORIZONTAL, 0, 100, 1);
    gtk_scale_set_draw_value (GTK_SCALE (self->slider), TRUE);
    gtk_scale_set_value_pos (GTK_SCALE (self->slider), GTK_POS_LEFT);
    gtk_scale_set_format_value_func (GTK_SCALE (self->slider), format_percent, NULL, NULL);
    gtk_widget_add_css_class (self->slider, "numeric");
    gtk_widget_set_size_request (self->slider, 220, -1);
    gtk_widget_set_valign (self->slider, GTK_ALIGN_CENTER);
    set_accessible_label (self->slider, title);
    cc_turtle_scale_ignore_scroll (self->slider);
    g_signal_connect_object (self->slider, "value-changed", G_CALLBACK (on_slider_changed), self, G_CONNECT_SWAPPED);
    adw_action_row_add_suffix (ADW_ACTION_ROW (row), self->slider);
    return row;
}

static void
on_check_switched (CcBluetoothDevicePage *self, GParamSpec *pspec, GtkWidget *row)
{
    if (self->syncing)
        return;
    cc_budslink_set_check (get_budslink (self), self->path, GPOINTER_TO_INT (g_object_get_data (G_OBJECT (row), "id")),
                           GPOINTER_TO_INT (g_object_get_data (G_OBJECT (row), "index")),
                           adw_switch_row_get_active (ADW_SWITCH_ROW (row)));
    queue_settle (self);
}

static void
on_more_activated (CcBluetoothDevicePage *self)
{
    cc_budslink_open_settings (get_budslink (self), self->path);
}

static void
add_listening_row (CcBluetoothDevicePage *self, GtkWidget *row)
{
    adw_preferences_group_add (ADW_PREFERENCES_GROUP (self->listening_group), row);
    g_ptr_array_add (self->listening_rows, row);
}

/* What decides which rows there are, not their values. */
static void
append_key (GString *key, const char *title, int id, GPtrArray *choices)
{
    g_string_append_printf (key, "%d\x1f%s\x1f", id, title != NULL ? title : "");
    for (guint i = 0; choices != NULL && i < choices->len; i++) {
        CcBudsLinkChoice *choice = g_ptr_array_index (choices, i);

        g_string_append_printf (key, "%d\x1f%s\x1f%s\x1f", choice->index, choice->name,
                                choice->icon != NULL ? choice->icon : "");
    }
    g_string_append_c (key, '\n');
}

static void
build_listening (CcBluetoothDevicePage *self, GPtrArray *toggles, CcBudsLinkBox *box)
{
    GtkWidget *more;

    for (guint i = 0; i < self->listening_rows->len; i++)
        adw_preferences_group_remove (ADW_PREFERENCES_GROUP (self->listening_group),
                                      g_ptr_array_index (self->listening_rows, i));
    g_ptr_array_set_size (self->listening_rows, 0);
    self->slider = NULL;
    g_clear_handle_id (&self->slider_timeout_id, g_source_remove);

    for (guint i = 0; i < toggles->len; i++) {
        CcBudsLinkToggle *toggle = g_ptr_array_index (toggles, i);

        add_listening_row (self, create_segment_row (self, toggle->title, toggle->id, FALSE, toggle->choices));
    }
    if (box != NULL && box->type == CC_BUDSLINK_BOX_SLIDER) {
        add_listening_row (self, create_slider_row (self, box));
    } else if (box != NULL && box->type == CC_BUDSLINK_BOX_RADIO && box->choices->len > 0) {
        add_listening_row (self, create_segment_row (self, box->title, box->id, TRUE, box->choices));
    } else if (box != NULL && box->type == CC_BUDSLINK_BOX_CHECKS) {
        for (guint i = 0; i < box->choices->len; i++) {
            CcBudsLinkChoice *choice = g_ptr_array_index (box->choices, i);
            GtkWidget *row = adw_switch_row_new ();

            adw_preferences_row_set_use_markup (ADW_PREFERENCES_ROW (row), FALSE);
            adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), choice->name);
            g_object_set_data (G_OBJECT (row), "id", GINT_TO_POINTER (box->id));
            g_object_set_data (G_OBJECT (row), "index", GINT_TO_POINTER (choice->index));
            g_signal_connect_object (row, "notify::active", G_CALLBACK (on_check_switched), self, G_CONNECT_SWAPPED);
            add_listening_row (self, row);
        }
    }

    more = adw_action_row_new ();
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (more), _("More Settings"));
    adw_action_row_set_subtitle (ADW_ACTION_ROW (more), _("Equalizer, press controls and more in BudsLink"));
    adw_action_row_add_suffix (ADW_ACTION_ROW (more), gtk_image_new_from_icon_name ("external-link-symbolic"));
    gtk_list_box_row_set_activatable (GTK_LIST_BOX_ROW (more), TRUE);
    g_signal_connect_object (more, "activated", G_CALLBACK (on_more_activated), self, G_CONNECT_SWAPPED);
    add_listening_row (self, more);
}

static void
sync_segments (GtkWidget *row, int value)
{
    AdwToggleGroup *group = g_object_get_data (G_OBJECT (row), "segments");
    g_autofree char *name = g_strdup_printf ("%d", value);

    if (adw_toggle_group_get_toggle_by_name (group, name) != NULL)
        adw_toggle_group_set_active_name (group, name);
    else
        adw_toggle_group_set_active (group, GTK_INVALID_LIST_POSITION);
    sync_segment_labels (group);
}

static void
sync_listening (CcBluetoothDevicePage *self)
{
    CcBudsLink *budslink = get_budslink (self);
    gboolean shown = cc_bluetooth_store_is_connected (self->store, self->path)
                     && cc_budslink_has_device (budslink, self->path);
    g_autoptr(GPtrArray) toggles = NULL;
    g_autoptr(GString) key = NULL;
    CcBudsLinkBox *box;
    guint n = 0;

    gtk_widget_set_visible (self->listening_group, shown);
    if (!shown)
        return;

    toggles = cc_budslink_get_toggles (budslink, self->path);
    box = cc_budslink_get_box (budslink, self->path);
    key = g_string_new (NULL);
    for (guint i = 0; i < toggles->len; i++) {
        CcBudsLinkToggle *toggle = g_ptr_array_index (toggles, i);

        append_key (key, toggle->title, toggle->id, toggle->choices);
    }
    if (box != NULL) {
        g_string_append_printf (key, "box %d ", box->type);
        append_key (key, box->title, box->id, box->choices);
    }
    if (g_strcmp0 (key->str, self->listening_key) != 0) {
        g_free (self->listening_key);
        self->listening_key = g_strdup (key->str);
        build_listening (self, toggles, box);
    }

    for (guint i = 0; i < toggles->len; i++)
        sync_segments (g_ptr_array_index (self->listening_rows, n++),
                       ((CcBudsLinkToggle *) g_ptr_array_index (toggles, i))->value);
    if (box != NULL) {
        if (box->type == CC_BUDSLINK_BOX_SLIDER) {
            /* Not under the user's hand. */
            if (self->slider_timeout_id == 0)
                gtk_range_set_value (GTK_RANGE (self->slider), box->value);
        } else if (box->type == CC_BUDSLINK_BOX_RADIO && box->choices->len > 0) {
            sync_segments (g_ptr_array_index (self->listening_rows, n), box->value);
        } else if (box->type == CC_BUDSLINK_BOX_CHECKS) {
            for (guint i = 0; i < box->choices->len; i++)
                adw_switch_row_set_active (ADW_SWITCH_ROW (g_ptr_array_index (self->listening_rows, n++)),
                                           ((CcBudsLinkChoice *) g_ptr_array_index (box->choices, i))->active);
        }
        cc_budslink_box_free (box);
    }
}

/* ---- name and icon ------------------------------------------------------- */

static void
on_name_applied (CcBluetoothDevicePage *self)
{
    g_autofree char *original = cc_bluetooth_store_get_original_name (self->store, self->path);
    g_autofree char *icon = cc_bluetooth_store_get_custom_icon (self->store, self->path);
    g_autofree char *name = g_strdup (gtk_editable_get_text (GTK_EDITABLE (self->name_row)));

    g_strstrip (name);
    /* The device's own name, or none: nothing to remember. */
    cc_bluetooth_store_set_custom (self->store, self->path,
                                   *name != '\0' && g_strcmp0 (name, original) != 0 ? name : NULL, icon);
    /* Shows the name that counts now, trimmed. */
    g_clear_pointer (&self->shown_name, g_free);
}

static void
on_icon_toggled (CcBluetoothDevicePage *self, GtkToggleButton *button)
{
    g_autofree char *name = NULL;

    if (self->syncing || !gtk_toggle_button_get_active (button))
        return;
    name = cc_bluetooth_store_get_custom_name (self->store, self->path);
    cc_bluetooth_store_set_custom (self->store, self->path, name, g_object_get_data (G_OBJECT (button), "icon"));
}

static void
on_reset_clicked (CcBluetoothDevicePage *self)
{
    cc_bluetooth_store_set_custom (self->store, self->path, NULL, NULL);
    g_clear_pointer (&self->shown_name, g_free);
    gtk_widget_grab_focus (self->auto_icon);
}

static void
sync_custom (CcBluetoothDevicePage *self)
{
    g_autofree char *name = cc_bluetooth_store_get_name (self->store, self->path);
    g_autofree char *custom_name = cc_bluetooth_store_get_custom_name (self->store, self->path);
    g_autofree char *custom_icon = cc_bluetooth_store_get_custom_icon (self->store, self->path);
    GtkWidget *chosen = NULL;

    /* A name being typed stays. */
    if (g_strcmp0 (name, self->shown_name) != 0) {
        g_free (self->shown_name);
        self->shown_name = g_strdup (name);
        gtk_editable_set_text (GTK_EDITABLE (self->name_row), name);
        /* That wasn't typed: there's nothing to apply. */
        adw_entry_row_set_show_apply_button (ADW_ENTRY_ROW (self->name_row), FALSE);
        adw_entry_row_set_show_apply_button (ADW_ENTRY_ROW (self->name_row), TRUE);
    }

    if (custom_icon == NULL)
        chosen = self->auto_icon;
    for (GtkWidget *child = gtk_widget_get_first_child (self->icon_flow); child != NULL;
         child = gtk_widget_get_next_sibling (child)) {
        GtkWidget *button = gtk_flow_box_child_get_child (GTK_FLOW_BOX_CHILD (child));

        if (custom_icon != NULL && g_strcmp0 (g_object_get_data (G_OBJECT (button), "icon"), custom_icon) == 0)
            chosen = button;
        /* None is chosen for an icon that isn't one of these. */
        if (chosen == NULL)
            gtk_toggle_button_set_active (GTK_TOGGLE_BUTTON (button), FALSE);
    }
    if (chosen != NULL)
        gtk_toggle_button_set_active (GTK_TOGGLE_BUTTON (chosen), TRUE);

    gtk_widget_set_visible (self->reset_button, custom_name != NULL || custom_icon != NULL);
}

static GtkWidget *
add_icon_choice (CcBluetoothDevicePage *self, const char *icon, const char *name)
{
    GtkWidget *button = gtk_toggle_button_new ();
    GtkWidget *child;

    if (icon != NULL)
        gtk_button_set_icon_name (GTK_BUTTON (button), icon);
    else
        gtk_button_set_label (GTK_BUTTON (button), name);
    gtk_widget_add_css_class (button, "flat");
    gtk_widget_add_css_class (button, "turtle-bt-icon-choice");
    gtk_widget_set_tooltip_text (button, icon != NULL ? name : _("The device’s own icon"));
    g_object_set_data (G_OBJECT (button), "icon", (gpointer) icon);
    if (self->auto_icon != NULL)
        gtk_toggle_button_set_group (GTK_TOGGLE_BUTTON (button), GTK_TOGGLE_BUTTON (self->auto_icon));
    g_signal_connect_object (button, "toggled", G_CALLBACK (on_icon_toggled), self, G_CONNECT_SWAPPED);

    gtk_flow_box_append (GTK_FLOW_BOX (self->icon_flow), button);
    /* The button takes the focus, not the place it's in. */
    child = gtk_widget_get_parent (button);
    gtk_widget_set_focusable (child, FALSE);
    return button;
}

static GtkWidget *
create_custom_group (CcBluetoothDevicePage *self)
{
    GtkWidget *group = adw_preferences_group_new ();
    GtkWidget *icon_row = adw_preferences_row_new ();
    GtkWidget *box = gtk_box_new (GTK_ORIENTATION_VERTICAL, 9);
    GtkWidget *label = gtk_label_new (_("Icon"));

    adw_preferences_group_set_title (ADW_PREFERENCES_GROUP (group), _("Name &amp; Icon"));

    self->reset_button = gtk_button_new_with_label (_("Reset"));
    gtk_widget_set_valign (self->reset_button, GTK_ALIGN_CENTER);
    gtk_widget_add_css_class (self->reset_button, "flat");
    g_signal_connect_swapped (self->reset_button, "clicked", G_CALLBACK (on_reset_clicked), self);
    adw_preferences_group_set_header_suffix (ADW_PREFERENCES_GROUP (group), self->reset_button);

    self->name_row = adw_entry_row_new ();
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (self->name_row), _("Name"));
    adw_entry_row_set_show_apply_button (ADW_ENTRY_ROW (self->name_row), TRUE);
    g_signal_connect_swapped (self->name_row, "apply", G_CALLBACK (on_name_applied), self);
    adw_preferences_group_add (ADW_PREFERENCES_GROUP (group), self->name_row);

    self->icon_flow = gtk_flow_box_new ();
    gtk_flow_box_set_selection_mode (GTK_FLOW_BOX (self->icon_flow), GTK_SELECTION_NONE);
    gtk_flow_box_set_homogeneous (GTK_FLOW_BOX (self->icon_flow), TRUE);
    gtk_flow_box_set_min_children_per_line (GTK_FLOW_BOX (self->icon_flow), ICON_COLUMNS / 2);
    gtk_flow_box_set_max_children_per_line (GTK_FLOW_BOX (self->icon_flow), ICON_COLUMNS);
    self->auto_icon = add_icon_choice (self, NULL, _("Auto"));
    for (guint i = 0; i < G_N_ELEMENTS (pickable_icons); i++)
        add_icon_choice (self, pickable_icons[i].icon, _(pickable_icons[i].name));
    set_accessible_label (self->icon_flow, _("Icon"));

    gtk_label_set_xalign (GTK_LABEL (label), 0);
    gtk_box_append (GTK_BOX (box), label);
    gtk_box_append (GTK_BOX (box), self->icon_flow);
    gtk_widget_set_margin_top (box, 12);
    gtk_widget_set_margin_bottom (box, 12);
    gtk_widget_set_margin_start (box, 12);
    gtk_widget_set_margin_end (box, 12);
    gtk_list_box_row_set_child (GTK_LIST_BOX_ROW (icon_row), box);
    gtk_list_box_row_set_activatable (GTK_LIST_BOX_ROW (icon_row), FALSE);
    gtk_widget_set_focusable (icon_row, FALSE);
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (icon_row), _("Icon"));
    adw_preferences_group_add (ADW_PREFERENCES_GROUP (group), icon_row);
    return group;
}

/* ---- the device ---------------------------------------------------------- */

static void
on_mouse_activated (CcBluetoothDevicePage *self)
{
    g_signal_emit (self, signals[OPEN_PANEL], 0, "mouse");
}

static void
on_keyboard_activated (CcBluetoothDevicePage *self)
{
    g_signal_emit (self, signals[OPEN_PANEL], 0, "keyboard");
}

static void
on_send_activated (CcBluetoothDevicePage *self)
{
    g_autofree char *address = cc_bluetooth_store_get_address (self->store, self->path);
    g_autofree char *name = cc_bluetooth_store_get_name (self->store, self->path);
    g_autoptr(GError) error = NULL;

    if (!bluetooth_send_to_address (address, name, &error))
        g_warning ("Failed to start bluetooth-sendto: %s", error != NULL ? error->message : "unknown error");
}

static void
on_remove_confirmed (CcBluetoothDevicePage *self)
{
    cc_bluetooth_store_remove_device (self->store, self->path);
}

static void
on_remove_activated (CcBluetoothDevicePage *self)
{
    g_autofree char *name = cc_bluetooth_store_get_name (self->store, self->path);
    AdwDialog *dialog = adw_alert_dialog_new (_("Remove Device?"), NULL);

    adw_alert_dialog_format_body (ADW_ALERT_DIALOG (dialog),
                                  /* Translators: %s is a device name like "MyPhone" */
                                  _("To use %s again, you’ll have to pair it again."), name);
    adw_alert_dialog_add_responses (ADW_ALERT_DIALOG (dialog), "cancel", _("_Cancel"), "remove", _("_Remove"), NULL);
    adw_alert_dialog_set_response_appearance (ADW_ALERT_DIALOG (dialog), "remove", ADW_RESPONSE_DESTRUCTIVE);
    g_signal_connect_object (dialog, "response::remove", G_CALLBACK (on_remove_confirmed), self, G_CONNECT_SWAPPED);
    adw_dialog_present (dialog, GTK_WIDGET (self));
}

static void
sync_device (CcBluetoothDevicePage *self)
{
    guint type = cc_bluetooth_store_get_device_type (self->store, self->path);
    g_autofree char *address = cc_bluetooth_store_get_address (self->store, self->path);
    g_auto(GStrv) uuids = cc_bluetooth_store_get_uuids (self->store, self->path);
    g_autofree char *sendto = g_find_program_in_path ("bluetooth-sendto");

    adw_action_row_set_subtitle (ADW_ACTION_ROW (self->type_row), bluetooth_type_to_string (type));
    adw_action_row_set_subtitle (ADW_ACTION_ROW (self->address_row), address != NULL ? address : "");
    gtk_widget_set_visible (self->mouse_row, type == BLUETOOTH_TYPE_MOUSE || type == BLUETOOTH_TYPE_TABLET);
    gtk_widget_set_visible (self->keyboard_row, type == BLUETOOTH_TYPE_KEYBOARD);
    gtk_widget_set_visible (self->send_row, sendto != NULL && uuids != NULL
                                                && g_strv_contains ((const char *const *) uuids, "OBEXObjectPush"));
}

static GtkWidget *
create_property_row (const char *title)
{
    GtkWidget *row = adw_action_row_new ();

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    adw_action_row_set_subtitle_selectable (ADW_ACTION_ROW (row), TRUE);
    gtk_widget_add_css_class (row, "property");
    return row;
}

static GtkWidget *
create_link_row (CcBluetoothDevicePage *self, const char *title, GCallback callback)
{
    GtkWidget *row = cc_turtle_nav_row_new (title, NULL, NULL);

    g_signal_connect_object (row, "activated", callback, self, G_CONNECT_SWAPPED);
    return row;
}

static GtkWidget *
create_device_group (CcBluetoothDevicePage *self)
{
    AdwPreferencesGroup *group = ADW_PREFERENCES_GROUP (adw_preferences_group_new ());

    adw_preferences_group_set_title (group, _("Device"));
    self->type_row = create_property_row (_("Type"));
    adw_preferences_group_add (group, self->type_row);
    self->address_row = create_property_row (_("Address"));
    adw_preferences_group_add (group, self->address_row);
    self->mouse_row = create_link_row (self, _("Mouse Settings"), G_CALLBACK (on_mouse_activated));
    adw_preferences_group_add (group, self->mouse_row);
    self->keyboard_row = create_link_row (self, _("Keyboard Settings"), G_CALLBACK (on_keyboard_activated));
    adw_preferences_group_add (group, self->keyboard_row);
    self->send_row = create_link_row (self, _("Send Files…"), G_CALLBACK (on_send_activated));
    adw_preferences_group_add (group, self->send_row);
    return GTK_WIDGET (group);
}

static GtkWidget *
create_remove_group (CcBluetoothDevicePage *self)
{
    GtkWidget *group = adw_preferences_group_new ();
    GtkWidget *row = adw_button_row_new ();

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), _("Remove Device…"));
    gtk_widget_add_css_class (row, "destructive-action");
    g_signal_connect_object (row, "activated", G_CALLBACK (on_remove_activated), self, G_CONNECT_SWAPPED);
    adw_preferences_group_add (ADW_PREFERENCES_GROUP (group), row);
    return group;
}

/* -------------------------------------------------------------------------- */

static void
sync_page (CcBluetoothDevicePage *self)
{
    if (!cc_bluetooth_store_is_paired (self->store, self->path)) {
        g_signal_emit (self, signals[GONE], 0);
        return;
    }
    self->syncing = TRUE;
    sync_head (self);
    sync_sound (self);
    sync_listening (self);
    sync_custom (self);
    sync_device (self);
    self->syncing = FALSE;
}

static void
cc_bluetooth_device_page_dispose (GObject *object)
{
    CcBluetoothDevicePage *self = CC_BLUETOOTH_DEVICE_PAGE (object);

    g_clear_handle_id (&self->settle_id, g_source_remove);
    if (self->slider_timeout_id != 0) {
        g_clear_handle_id (&self->slider_timeout_id, g_source_remove);
        cc_budslink_set_slider_dragging (get_budslink (self), self->path, self->slider_id, FALSE);
    }
    if (self->store != NULL)
        g_signal_handlers_disconnect_by_data (self->store, self);
    g_clear_object (&self->store);
    g_clear_pointer (&self->path, g_free);
    g_clear_pointer (&self->shown_name, g_free);
    g_clear_pointer (&self->listening_key, g_free);
    g_clear_pointer (&self->listening_rows, g_ptr_array_unref);

    G_OBJECT_CLASS (cc_bluetooth_device_page_parent_class)->dispose (object);
}

static void
cc_bluetooth_device_page_class_init (CcBluetoothDevicePageClass *klass)
{
    G_OBJECT_CLASS (klass)->dispose = cc_bluetooth_device_page_dispose;

    signals[GONE] = g_signal_new ("gone", G_TYPE_FROM_CLASS (klass), G_SIGNAL_RUN_LAST, 0, NULL, NULL, NULL,
                                  G_TYPE_NONE, 0);
    signals[OPEN_PANEL] = g_signal_new ("open-panel", G_TYPE_FROM_CLASS (klass), G_SIGNAL_RUN_LAST, 0, NULL, NULL,
                                        NULL, G_TYPE_NONE, 1, G_TYPE_STRING);
}

static void
cc_bluetooth_device_page_init (CcBluetoothDevicePage *self)
{
    GtkWidget *toolbar = adw_toolbar_view_new ();
    GtkWidget *page = adw_preferences_page_new ();
    GtkWidget *groups[6];

    self->listening_rows = g_ptr_array_new ();
    self->listening_group = adw_preferences_group_new ();
    adw_preferences_group_set_title (ADW_PREFERENCES_GROUP (self->listening_group), _("Listening"));

    groups[0] = create_head (self);
    groups[1] = self->sound_group = create_sound_group (self);
    groups[2] = self->listening_group;
    groups[3] = self->custom_group = create_custom_group (self);
    groups[4] = create_device_group (self);
    groups[5] = create_remove_group (self);
    for (guint i = 0; i < G_N_ELEMENTS (groups); i++)
        adw_preferences_page_add (ADW_PREFERENCES_PAGE (page), ADW_PREFERENCES_GROUP (groups[i]));

    adw_toolbar_view_add_top_bar (ADW_TOOLBAR_VIEW (toolbar), adw_header_bar_new ());
    adw_toolbar_view_set_content (ADW_TOOLBAR_VIEW (toolbar), page);
    adw_navigation_page_set_child (ADW_NAVIGATION_PAGE (self), toolbar);
}

AdwNavigationPage *
cc_bluetooth_device_page_new (CcBluetoothStore *store, const char *path)
{
    CcBluetoothDevicePage *self = g_object_new (CC_TYPE_BLUETOOTH_DEVICE_PAGE, NULL);

    self->store = g_object_ref (store);
    self->path = g_strdup (path);
    gtk_widget_set_visible (self->custom_group, cc_bluetooth_store_can_customize (store));
    g_signal_connect_object (store, "changed", G_CALLBACK (sync_page), self, G_CONNECT_SWAPPED);
    sync_page (self);
    return ADW_NAVIGATION_PAGE (self);
}
