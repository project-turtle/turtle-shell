/*
 * Copyright (C) 2010 Intel, Inc
 * Copyright (C) 2012 Red Hat, Inc.
 *
 * This program is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation; either version 2 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program; if not, see <http://www.gnu.org/licenses/>.
 *
 * Authors: Thomas Wood <thomas.wood@intel.com>
 *          Rodrigo Moya <rodrigo@gnome.org>
 *          Ondrej Holy <oholy@redhat.com>
 *
 */

#include <config.h>

#include <gdesktop-enums.h>
#include <glib/gi18n.h>
#include <gtk/gtk.h>
#include <math.h>

#include "cc-illustrated-row.h"
#include "cc-list-row-info-button.h"
#include "cc-split-row.h"
#include "shell/cc-window.h"

#include "cc-mouse-panel.h"
#include "cc-mouse-resources.h"
#include "cc-mouse-test.h"
#include "cc-touchpad-calibration.h"
#include "gsd-device-manager.h"
#include "gsd-input-helper.h"

struct _CcMousePanel {
    CcPanel parent_instance;

    GtkSwitch *mouse_accel_switch;
    AdwPreferencesGroup *mouse_group;
    CcSplitRow *mouse_scroll_direction_row;
    GtkScale *mouse_speed_scale;
    GtkWindow *mouse_test;

    AdwToggleGroup *primary_toggle_group;
    CcSplitRow *two_finger_push_row;
    GtkStack *title_stack;
    CcIllustratedRow *tap_to_click_row;
    GtkSwitch *tap_to_click_switch;
    AdwViewStackPage *touchpad_stack_page;
    CcSplitRow *touchpad_scroll_direction_row;
    CcSplitRow *touchpad_scroll_method_row;
    GtkScale *touchpad_speed_scale;
    AdwSwitchRow *touchpad_toggle_row;
    AdwSwitchRow *touchpad_typing_row;
    AdwSwitchRow *touchpad_external_mouse_row;

    /* turtle-settings: shake to find pointer, touchpad speed, swipe down */
    AdwSwitchRow *shake_enabled_row;
    AdwActionRow *shake_sensitivity_row;
    GtkAdjustment *shake_sensitivity_adjustment;
    AdwComboRow *touchpad_swipe_down_row;
    AdwComboRow *background_click_row;
    AdwPreferencesGroup *touchpad_speed_group;
    AdwActionRow *touchpad_scroll_speed_row;
    GtkScale *touchpad_scroll_speed_scale;
    AdwActionRow *touchpad_gesture_speed_row;
    GtkScale *touchpad_gesture_speed_scale;
    AdwButtonRow *touchpad_calibrate_row;
    GSettings *turtle_settings;
    gboolean updating_turtle;

    GtkSwitch *pointingstick_accel_switch;
    AdwViewStackPage *pointingstick_stack_page;
    GtkScale *pointingstick_speed_scale;
    GtkWindow *pointingstick_test;

    GSettings *mouse_settings;
    GSettings *touchpad_settings;
    GSettings *pointingstick_settings;

    gboolean have_mouse;
    gboolean have_touchpad;
    gboolean have_touchscreen;
    gboolean have_pointingstick;

    GtkGesture *left_gesture;
    GtkGesture *right_gesture;
};

CC_PANEL_REGISTER (CcMousePanel, cc_mouse_panel)

static void
setup_title_stack (CcMousePanel *self)
{
    gboolean have_pointingstick;
    gboolean have_touchpad;

    have_touchpad = self->have_touchpad;
    have_pointingstick = self->have_pointingstick;

    if (have_touchpad) {
        /* show all touchpad knobs */
        gboolean have_two_finger_scrolling = TRUE;
        gboolean have_tap_to_click = TRUE;

        gtk_widget_set_visible (GTK_WIDGET (self->touchpad_scroll_method_row), have_two_finger_scrolling);
        gtk_widget_set_visible (GTK_WIDGET (self->tap_to_click_row), have_tap_to_click);
    }

    adw_view_stack_page_set_visible (self->touchpad_stack_page, have_touchpad);
    adw_view_stack_page_set_visible (self->pointingstick_stack_page, have_pointingstick);
    gtk_stack_set_visible_child_name (self->title_stack, have_pointingstick || have_touchpad ? "switcher" : "title");
}

static void
on_primary_button_changed_cb (CcMousePanel *self)
{
    const char *active_name;

    active_name = adw_toggle_group_get_active_name (self->primary_toggle_group);

    if (!active_name)
        return;

    if (g_strcmp0 (active_name, "left") == 0)
        g_settings_set_boolean (self->mouse_settings, "left-handed", FALSE);
    else
        g_settings_set_boolean (self->mouse_settings, "left-handed", TRUE);
}

static void
on_touchpad_scroll_method_changed_cb (CcMousePanel *self)
{
    gboolean two_finger;

    two_finger = cc_split_row_get_use_default (self->touchpad_scroll_method_row);

    if (g_settings_get_boolean (self->touchpad_settings, "two-finger-scrolling-enabled") == two_finger)
        return;

    g_settings_set_boolean (self->touchpad_settings, "two-finger-scrolling-enabled", two_finger);
}

static gboolean
get_touchpad_enabled (GSettings *settings)
{
    GDesktopDeviceSendEvents send_events;

    send_events = g_settings_get_enum (settings, "send-events");

    return send_events == G_DESKTOP_DEVICE_SEND_EVENTS_ENABLED;
}

static gboolean
can_disable_touchpad (CcMousePanel *self)
{
    if (!self->have_touchpad)
        return FALSE;

    g_debug ("Should we show the row to enable touchpad: have_mouse: %s have_touchscreen: %s\n",
             self->have_mouse ? "true" : "false", self->have_touchscreen ? "true" : "false");

    /* Let's show the button when a mouse, touchscreen or pointing stick is present */
    if (self->have_mouse || self->have_touchscreen || self->have_pointingstick)
        return TRUE;

    /* Let's also show when the touchpad is disabled. */
    if (!get_touchpad_enabled (self->touchpad_settings))
        return TRUE;

    return FALSE;
}

static gboolean
touchpad_enabled_get_mapping (GValue *value, GVariant *variant, gpointer user_data)
{
    gboolean enabled;

    enabled = g_strcmp0 (g_variant_get_string (variant, NULL), "disabled") != 0;
    g_value_set_boolean (value, enabled);

    return TRUE;
}

static GVariant *
touchpad_enabled_set_mapping (const GValue *value, const GVariantType *type, gpointer user_data)
{
    gboolean enabled;

    enabled = g_value_get_boolean (value);

    return g_variant_new_string (enabled ? "enabled" : "disabled");
}

static gboolean
touchpad_disable_on_external_mouse_get_mapping (GValue *value, GVariant *variant, gpointer user_data)
{
    gboolean disabled;

    disabled = g_strcmp0 (g_variant_get_string (variant, NULL), "disabled-on-external-mouse") == 0;
    g_value_set_boolean (value, disabled);

    return TRUE;
}

static GVariant *
touchpad_disable_on_external_mouse_set_mapping (const GValue *value, const GVariantType *type, gpointer user_data)
{
    gboolean disabled;

    disabled = g_value_get_boolean (value);

    return g_variant_new_string (disabled ? "disabled-on-external-mouse" : "enabled");
}

static gboolean
click_method_get_mapping (GValue *value, GVariant *variant, gpointer user_data)
{
    gboolean is_default;

    is_default = g_strcmp0 (g_variant_get_string (variant, NULL), "fingers") == 0;
    g_value_set_boolean (value, is_default);

    return TRUE;
}

static GVariant *
click_method_set_mapping (const GValue *value, const GVariantType *type, gpointer user_data)
{
    gboolean is_default;

    is_default = g_value_get_boolean (value);

    return g_variant_new_string (is_default ? "fingers" : "areas");
}

static void
primary_toggle_right_click_pressed_cb (CcMousePanel *self, gint n_press, double x, double y)
{
    double primary_toggle_group_width;

    primary_toggle_group_width = gtk_widget_get_width (GTK_WIDGET (self->primary_toggle_group));

    if (x < primary_toggle_group_width / 2)
        adw_toggle_group_set_active_name (self->primary_toggle_group, "left");
    else
        adw_toggle_group_set_active_name (self->primary_toggle_group, "right");
}

static gboolean
mouse_accel_get_mapping (GValue *value, GVariant *variant, gpointer user_data)
{
    gboolean enabled;

    enabled = g_strcmp0 (g_variant_get_string (variant, NULL), "flat") != 0;
    g_value_set_boolean (value, enabled);

    return TRUE;
}

static GVariant *
mouse_accel_set_mapping (const GValue *value, const GVariantType *type, gpointer user_data)
{
    return g_variant_new_string (g_value_get_boolean (value) ? "default" : "flat");
}

static gboolean
pointingstick_accel_get_mapping (GValue *value, GVariant *variant, gpointer user_data)
{
    gboolean enabled;

    enabled = g_strcmp0 (g_variant_get_string (variant, NULL), "flat") != 0;
    g_value_set_boolean (value, enabled);

    return TRUE;
}

static GVariant *
pointingstick_accel_set_mapping (const GValue *value, const GVariantType *type, gpointer user_data)
{
    return g_variant_new_string (g_value_get_boolean (value) ? "default" : "flat");
}

/* ---- turtle-settings: touchpad scroll and gesture speed ----------------
 *
 * Scroll speed is the upstream key org.gnome.desktop.peripherals.touchpad
 * scroll-speed (what mutter!4952 / gnome-control-center!3358 use; Turtle
 * Shell applies it itself on stock Mutter). Gesture speed is Turtle's
 * org.gnome.shell.turtle touchpad-gesture-speed. The sliders are log2 scales
 * from 0.1x to 4x; calibration can go a little past them. */

#define TURTLE_SCHEMA "org.gnome.shell.turtle"
#define GESTURE_SPEED_KEY "touchpad-gesture-speed"

static gboolean
speed_get_mapping (GValue *value, GVariant *variant, gpointer user_data)
{
    double speed = CLAMP (g_variant_get_double (variant), CC_TOUCHPAD_SPEED_MIN, CC_TOUCHPAD_SPEED_MAX);

    g_value_set_double (value, log2 (speed));
    return TRUE;
}

static GVariant *
speed_set_mapping (const GValue *value, const GVariantType *type, gpointer user_data)
{
    double speed = exp2 (g_value_get_double (value));

    /* Two decimals are plenty, and keep 1.0 exactly at the middle mark. */
    speed = round (speed * 100.0) / 100.0;
    return g_variant_new_double (CLAMP (speed, CC_TOUCHPAD_SPEED_MIN, CC_TOUCHPAD_SPEED_MAX));
}

static char *
format_speed (GtkScale *scale, double value, gpointer user_data)
{
    /* Translators: a speed multiplier, e.g. "0.75×" */
    return g_strdup_printf (_("%.2f×"), exp2 (value));
}

static gboolean
schema_has_key (const char *schema_id, const char *key)
{
    GSettingsSchemaSource *source = g_settings_schema_source_get_default ();
    g_autoptr (GSettingsSchema) schema = NULL;

    if (source)
        schema = g_settings_schema_source_lookup (source, schema_id, TRUE);
    return schema && g_settings_schema_has_key (schema, key);
}

static const char *const SHAKE_SENSITIVITIES[] = {
    "low",
    "medium",
    "high",
};

static const char *const SWIPE_DOWN_ACTIONS[] = {
    "none",
    "apps",
    "search",
};

static const char *const BACKGROUND_CLICK_MODES[] = {
    "click-through",
    "focus-first",
    "focus-first-if-covered",
};

static guint
find_choice (const char *const *choices, gsize n_choices, const char *value, guint fallback)
{
    for (gsize i = 0; i < n_choices; i++) {
        if (g_strcmp0 (choices[i], value) == 0)
            return (guint) i;
    }
    return fallback;
}

static void
sync_shake_controls (CcMousePanel *self)
{
    gboolean enabled;
    g_autofree char *val = NULL;
    guint idx;

    if (self->turtle_settings == NULL ||
        !gtk_widget_get_visible (GTK_WIDGET (self->shake_enabled_row)))
        return;

    enabled = g_settings_get_boolean (self->turtle_settings, "shake-to-enlarge");
    gtk_widget_set_visible (GTK_WIDGET (self->shake_sensitivity_row), enabled);

    val = g_settings_get_string (self->turtle_settings, "shake-to-enlarge-sensitivity");
    idx = find_choice (SHAKE_SENSITIVITIES, G_N_ELEMENTS (SHAKE_SENSITIVITIES), val, 1);

    self->updating_turtle = TRUE;
    gtk_adjustment_set_value (self->shake_sensitivity_adjustment, (double) idx);
    self->updating_turtle = FALSE;
}

static void
on_shake_sensitivity_changed_cb (CcMousePanel *self)
{
    double value;
    guint idx;
    g_autofree char *current = NULL;

    if (self->updating_turtle || self->turtle_settings == NULL ||
        !gtk_widget_get_visible (GTK_WIDGET (self->shake_enabled_row)))
        return;

    value = gtk_adjustment_get_value (self->shake_sensitivity_adjustment);
    idx = (guint) CLAMP ((int) (value + 0.5), 0, (int) G_N_ELEMENTS (SHAKE_SENSITIVITIES) - 1);
    if (value != (double) idx) {
        self->updating_turtle = TRUE;
        gtk_adjustment_set_value (self->shake_sensitivity_adjustment, (double) idx);
        self->updating_turtle = FALSE;
    }

    current = g_settings_get_string (self->turtle_settings, "shake-to-enlarge-sensitivity");
    if (g_strcmp0 (current, SHAKE_SENSITIVITIES[idx]) != 0)
        g_settings_set_string (self->turtle_settings, "shake-to-enlarge-sensitivity",
                               SHAKE_SENSITIVITIES[idx]);
}

static void
sync_touchpad_swipe_down (CcMousePanel *self)
{
    guint idx = 1;

    if (self->turtle_settings == NULL ||
        !gtk_widget_get_visible (GTK_WIDGET (self->touchpad_swipe_down_row)))
        return;

    if (schema_has_key (TURTLE_SCHEMA, "spotlight-swipe-action")) {
        g_autofree char *val = g_settings_get_string (self->turtle_settings, "spotlight-swipe-action");
        idx = find_choice (SWIPE_DOWN_ACTIONS, G_N_ELEMENTS (SWIPE_DOWN_ACTIONS), val, 1);
    } else if (schema_has_key (TURTLE_SCHEMA, "spotlight-swipe-enabled")) {
        idx = g_settings_get_boolean (self->turtle_settings, "spotlight-swipe-enabled") ? 1 : 0;
    }

    self->updating_turtle = TRUE;
    adw_combo_row_set_selected (self->touchpad_swipe_down_row, idx);
    self->updating_turtle = FALSE;
}

static void
on_touchpad_swipe_down_changed_cb (CcMousePanel *self)
{
    guint idx;

    if (self->updating_turtle || self->turtle_settings == NULL)
        return;

    idx = adw_combo_row_get_selected (self->touchpad_swipe_down_row);
    if (idx >= G_N_ELEMENTS (SWIPE_DOWN_ACTIONS))
        return;

    if (schema_has_key (TURTLE_SCHEMA, "spotlight-swipe-action"))
        g_settings_set_string (self->turtle_settings, "spotlight-swipe-action",
                               SWIPE_DOWN_ACTIONS[idx]);
    if (schema_has_key (TURTLE_SCHEMA, "spotlight-swipe-enabled"))
        g_settings_set_boolean (self->turtle_settings, "spotlight-swipe-enabled", idx != 0);
}

static void
sync_background_click (CcMousePanel *self)
{
    g_autofree char *val = NULL;

    if (self->turtle_settings == NULL ||
        !gtk_widget_get_visible (GTK_WIDGET (self->background_click_row)))
        return;

    val = g_settings_get_string (self->turtle_settings, "background-window-click");
    self->updating_turtle = TRUE;
    adw_combo_row_set_selected (self->background_click_row,
                                find_choice (BACKGROUND_CLICK_MODES,
                                             G_N_ELEMENTS (BACKGROUND_CLICK_MODES),
                                             val, 0));
    self->updating_turtle = FALSE;
}

static void
on_background_click_changed_cb (CcMousePanel *self)
{
    guint idx;

    if (self->updating_turtle || self->turtle_settings == NULL)
        return;

    idx = adw_combo_row_get_selected (self->background_click_row);
    if (idx < G_N_ELEMENTS (BACKGROUND_CLICK_MODES))
        g_settings_set_string (self->turtle_settings, "background-window-click",
                               BACKGROUND_CLICK_MODES[idx]);
}

static void
on_turtle_settings_changed (GSettings *settings, const char *key, CcMousePanel *self)
{
    if (g_strcmp0 (key, "shake-to-enlarge") == 0 ||
        g_strcmp0 (key, "shake-to-enlarge-sensitivity") == 0)
        sync_shake_controls (self);
    else if (g_strcmp0 (key, "spotlight-swipe-action") == 0 ||
             g_strcmp0 (key, "spotlight-swipe-enabled") == 0)
        sync_touchpad_swipe_down (self);
    else if (g_strcmp0 (key, "background-window-click") == 0)
        sync_background_click (self);
}

static void
setup_touchpad_speed (CcMousePanel *self)
{
    gboolean have_scroll_speed = schema_has_key ("org.gnome.desktop.peripherals.touchpad", "scroll-speed");
    gboolean have_gesture_speed = schema_has_key (TURTLE_SCHEMA, GESTURE_SPEED_KEY);
    gboolean have_shake = schema_has_key (TURTLE_SCHEMA, "shake-to-enlarge") &&
                          schema_has_key (TURTLE_SCHEMA, "shake-to-enlarge-sensitivity");
    gboolean have_swipe = schema_has_key (TURTLE_SCHEMA, "spotlight-swipe-action") ||
                          schema_has_key (TURTLE_SCHEMA, "spotlight-swipe-enabled");
    gboolean have_background_click = schema_has_key (TURTLE_SCHEMA, "background-window-click");

    gtk_widget_set_visible (GTK_WIDGET (self->touchpad_scroll_speed_row), have_scroll_speed);
    gtk_widget_set_visible (GTK_WIDGET (self->touchpad_gesture_speed_row), have_gesture_speed);
    /* Calibration divides out the current scroll speed, so it needs the key. */
    gtk_widget_set_visible (GTK_WIDGET (self->touchpad_calibrate_row), have_scroll_speed);

    if (have_scroll_speed) {
        gtk_scale_set_format_value_func (self->touchpad_scroll_speed_scale, format_speed, NULL, NULL);
        g_settings_bind_with_mapping (self->touchpad_settings, "scroll-speed",
                                      gtk_range_get_adjustment (GTK_RANGE (self->touchpad_scroll_speed_scale)),
                                      "value", G_SETTINGS_BIND_DEFAULT | G_SETTINGS_BIND_NO_SENSITIVITY,
                                      speed_get_mapping, speed_set_mapping, NULL, NULL);
    }

    if (have_gesture_speed || have_shake || have_swipe || have_background_click)
        self->turtle_settings = g_settings_new (TURTLE_SCHEMA);

    if (have_gesture_speed) {
        gtk_scale_set_format_value_func (self->touchpad_gesture_speed_scale, format_speed, NULL, NULL);
        g_settings_bind_with_mapping (self->turtle_settings, GESTURE_SPEED_KEY,
                                      gtk_range_get_adjustment (GTK_RANGE (self->touchpad_gesture_speed_scale)),
                                      "value", G_SETTINGS_BIND_DEFAULT | G_SETTINGS_BIND_NO_SENSITIVITY,
                                      speed_get_mapping, speed_set_mapping, NULL, NULL);
    }

    if (have_shake) {
        gtk_widget_set_visible (GTK_WIDGET (self->shake_enabled_row), TRUE);
        g_settings_bind (self->turtle_settings, "shake-to-enlarge",
                         self->shake_enabled_row, "active",
                         G_SETTINGS_BIND_DEFAULT);
        sync_shake_controls (self);
    }

    if (have_swipe) {
        gtk_widget_set_visible (GTK_WIDGET (self->touchpad_swipe_down_row), TRUE);
        sync_touchpad_swipe_down (self);
    }

    if (have_background_click) {
        gtk_widget_set_visible (GTK_WIDGET (self->background_click_row), TRUE);
        sync_background_click (self);
    }

    if (self->turtle_settings != NULL) {
        g_signal_connect_object (self->turtle_settings, "changed",
                                 G_CALLBACK (on_turtle_settings_changed), self, 0);
    }
}

static void test_button_row_activated_cb (CcMousePanel *self);

static void
on_calibrated_cb (CcMousePanel *self, double scroll_speed, double gesture_speed)
{
    g_settings_set_double (self->touchpad_settings, "scroll-speed", scroll_speed);
    if (self->turtle_settings)
        g_settings_set_double (self->turtle_settings, GESTURE_SPEED_KEY, gesture_speed);

    /* Try it out right away. */
    test_button_row_activated_cb (self);
}

static void
calibrate_button_row_activated_cb (CcMousePanel *self)
{
    CcTouchpadCalibration *dialog = cc_touchpad_calibration_new ();

    g_signal_connect_object (dialog, "calibrated", G_CALLBACK (on_calibrated_cb), self, G_CONNECT_SWAPPED);
    adw_dialog_present (ADW_DIALOG (dialog), GTK_WIDGET (self));
}

/* Set up the property editors in the dialog. */
static void
setup_dialog (CcMousePanel *self)
{
    const char *active_toggle_name;
    gboolean left_handed;

    self->mouse_test = GTK_WINDOW (cc_mouse_test_new ());

    left_handed = g_settings_get_boolean (self->mouse_settings, "left-handed");
    active_toggle_name = left_handed ? "right" : "left";
    adw_toggle_group_set_active_name (self->primary_toggle_group, active_toggle_name);

    g_settings_bind (self->mouse_settings, "natural-scroll", self->mouse_scroll_direction_row, "use-default",
                     G_SETTINGS_BIND_INVERT_BOOLEAN);

    /* Mouse section */
    gtk_widget_set_visible (GTK_WIDGET (self->mouse_group), self->have_mouse);

    g_settings_bind (self->mouse_settings, "speed", gtk_range_get_adjustment (GTK_RANGE (self->mouse_speed_scale)),
                     "value", G_SETTINGS_BIND_DEFAULT);

    g_settings_bind_with_mapping (self->mouse_settings, "accel-profile", self->mouse_accel_switch, "active",
                                  G_SETTINGS_BIND_DEFAULT, mouse_accel_get_mapping, mouse_accel_set_mapping, NULL,
                                  NULL);

    /* Touchpad section */
    gtk_widget_set_visible (GTK_WIDGET (self->touchpad_toggle_row), can_disable_touchpad (self));

    g_settings_bind_with_mapping (self->touchpad_settings, "send-events", self->touchpad_toggle_row, "active",
                                  G_SETTINGS_BIND_DEFAULT, touchpad_enabled_get_mapping, touchpad_enabled_set_mapping,
                                  NULL, NULL);

    g_settings_bind_with_mapping (self->touchpad_settings, "send-events", self->touchpad_typing_row, "sensitive",
                                  G_SETTINGS_BIND_GET, touchpad_enabled_get_mapping, touchpad_enabled_set_mapping, NULL,
                                  NULL);

    g_settings_bind (self->touchpad_settings, "natural-scroll", self->touchpad_scroll_direction_row, "use-default",
                     G_SETTINGS_BIND_INVERT_BOOLEAN | G_SETTINGS_BIND_NO_SENSITIVITY);

    g_settings_bind (self->touchpad_settings, "speed",
                     gtk_range_get_adjustment (GTK_RANGE (self->touchpad_speed_scale)), "value",
                     G_SETTINGS_BIND_DEFAULT | G_SETTINGS_BIND_NO_SENSITIVITY);

    g_settings_bind (self->touchpad_settings, "tap-to-click", self->tap_to_click_switch, "active",
                     G_SETTINGS_BIND_DEFAULT | G_SETTINGS_BIND_NO_SENSITIVITY);

    g_settings_bind_with_mapping (self->touchpad_settings, "click-method", self->two_finger_push_row, "use-default",
                                  G_SETTINGS_BIND_DEFAULT, click_method_get_mapping, click_method_set_mapping, NULL,
                                  NULL);

    g_settings_bind (self->touchpad_settings, "two-finger-scrolling-enabled", self->touchpad_scroll_method_row,
                     "use-default", G_SETTINGS_BIND_DEFAULT | G_SETTINGS_BIND_NO_SENSITIVITY);

    g_settings_bind (self->touchpad_settings, "edge-scrolling-enabled", self->touchpad_scroll_method_row, "use-default",
                     G_SETTINGS_BIND_INVERT_BOOLEAN | G_SETTINGS_BIND_NO_SENSITIVITY);

    g_settings_bind (self->touchpad_settings, "disable-while-typing", self->touchpad_typing_row, "active",
                     G_SETTINGS_BIND_DEFAULT);

    g_settings_bind_with_mapping (self->touchpad_settings, "send-events", self->touchpad_external_mouse_row, "active",
                                  G_SETTINGS_BIND_DEFAULT, touchpad_disable_on_external_mouse_get_mapping,
                                  touchpad_disable_on_external_mouse_set_mapping, NULL, NULL);

    setup_touchpad_speed (self);

    /* Pointing stick section */
    g_settings_bind (self->pointingstick_settings, "speed",
                     gtk_range_get_adjustment (GTK_RANGE (self->pointingstick_speed_scale)), "value",
                     G_SETTINGS_BIND_DEFAULT);

    g_settings_bind_with_mapping (self->pointingstick_settings, "accel-profile", self->pointingstick_accel_switch,
                                  "active", G_SETTINGS_BIND_DEFAULT, pointingstick_accel_get_mapping,
                                  pointingstick_accel_set_mapping, NULL, NULL);

    setup_title_stack (self);
}

/* Callback issued when a button is clicked on the dialog */
static void
device_changed (CcMousePanel *self)
{
    self->have_touchpad = touchpad_is_present ();
    self->have_pointingstick = pointingstick_is_present ();

    setup_title_stack (self);

    self->have_mouse = mouse_is_present ();
    gtk_widget_set_visible (GTK_WIDGET (self->mouse_group), self->have_mouse);
    gtk_widget_set_visible (GTK_WIDGET (self->touchpad_toggle_row), can_disable_touchpad (self));
}

static void
cc_mouse_panel_direction_changed (GtkWidget *widget, GtkTextDirection previous_direction)
{
    CcMousePanel *self = CC_MOUSE_PANEL (widget);

    gtk_widget_set_direction (GTK_WIDGET (self->primary_toggle_group), GTK_TEXT_DIR_LTR);

    GTK_WIDGET_CLASS (cc_mouse_panel_parent_class)->direction_changed (widget, previous_direction);
}

static void
cc_mouse_panel_dispose (GObject *object)
{
    CcMousePanel *self = CC_MOUSE_PANEL (object);

    g_clear_object (&self->mouse_settings);
    g_clear_object (&self->touchpad_settings);
    g_clear_object (&self->turtle_settings);
    g_clear_pointer (&self->mouse_test, gtk_window_destroy);

    G_OBJECT_CLASS (cc_mouse_panel_parent_class)->dispose (object);
}

static const char *
cc_mouse_panel_get_help_uri (CcPanel *panel)
{
    return "help:gnome-help/mouse";
}

static void
test_button_row_activated_cb (CcMousePanel *self)
{
    gtk_window_set_transient_for (self->mouse_test, GTK_WINDOW (cc_panel_get_toplevel (CC_PANEL (self))));
    gtk_window_present (self->mouse_test);
}

static void
cc_mouse_panel_init (CcMousePanel *self)
{
    GsdDeviceManager *device_manager;

    g_resources_register (cc_mouse_get_resource ());

    gtk_widget_init_template (GTK_WIDGET (self));

    self->mouse_settings = g_settings_new ("org.gnome.desktop.peripherals.mouse");
    self->touchpad_settings = g_settings_new ("org.gnome.desktop.peripherals.touchpad");
    self->pointingstick_settings = g_settings_new ("org.gnome.desktop.peripherals.pointingstick");

    device_manager = gsd_device_manager_get ();
    g_signal_connect_object (device_manager, "device-added", G_CALLBACK (device_changed), self, G_CONNECT_SWAPPED);
    g_signal_connect_object (device_manager, "device-removed", G_CALLBACK (device_changed), self, G_CONNECT_SWAPPED);

    self->have_mouse = mouse_is_present ();
    self->have_touchpad = touchpad_is_present ();
    self->have_touchscreen = touchscreen_is_present ();
    self->have_pointingstick = pointingstick_is_present ();

    setup_dialog (self);
}

static void
cc_mouse_panel_class_init (CcMousePanelClass *klass)
{
    GObjectClass *object_class = G_OBJECT_CLASS (klass);
    GtkWidgetClass *widget_class = GTK_WIDGET_CLASS (klass);
    CcPanelClass *panel_class = CC_PANEL_CLASS (klass);

    panel_class->get_help_uri = cc_mouse_panel_get_help_uri;

    object_class->dispose = cc_mouse_panel_dispose;
    widget_class->direction_changed = cc_mouse_panel_direction_changed;

    g_type_ensure (CC_TYPE_ILLUSTRATED_ROW);
    g_type_ensure (CC_TYPE_SPLIT_ROW);
    g_type_ensure (CC_TYPE_LIST_ROW_INFO_BUTTON);
    g_type_ensure (CC_TYPE_MOUSE_TEST);
    g_type_ensure (CC_TYPE_TOUCHPAD_CALIBRATION);

    gtk_widget_class_set_template_from_resource (widget_class, "/org/gnome/control-center/mouse/cc-mouse-panel.ui");

    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, mouse_accel_switch);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, mouse_group);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, mouse_scroll_direction_row);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, mouse_speed_scale);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, pointingstick_accel_switch);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, pointingstick_stack_page);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, pointingstick_speed_scale);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, primary_toggle_group);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, title_stack);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, tap_to_click_row);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, tap_to_click_switch);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, touchpad_scroll_direction_row);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, touchpad_scroll_method_row);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, touchpad_stack_page);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, touchpad_speed_scale);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, touchpad_toggle_row);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, touchpad_typing_row);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, touchpad_external_mouse_row);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, two_finger_push_row);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, shake_enabled_row);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, shake_sensitivity_row);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, shake_sensitivity_adjustment);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, touchpad_swipe_down_row);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, background_click_row);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, touchpad_speed_group);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, touchpad_scroll_speed_row);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, touchpad_scroll_speed_scale);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, touchpad_gesture_speed_row);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, touchpad_gesture_speed_scale);
    gtk_widget_class_bind_template_child (widget_class, CcMousePanel, touchpad_calibrate_row);

    gtk_widget_class_bind_template_callback (widget_class, on_primary_button_changed_cb);
    gtk_widget_class_bind_template_callback (widget_class, on_shake_sensitivity_changed_cb);
    gtk_widget_class_bind_template_callback (widget_class, on_touchpad_swipe_down_changed_cb);
    gtk_widget_class_bind_template_callback (widget_class, on_background_click_changed_cb);
    gtk_widget_class_bind_template_callback (widget_class, on_touchpad_scroll_method_changed_cb);
    gtk_widget_class_bind_template_callback (widget_class, primary_toggle_right_click_pressed_cb);
    gtk_widget_class_bind_template_callback (widget_class, test_button_row_activated_cb);
    gtk_widget_class_bind_template_callback (widget_class, calibrate_button_row_activated_cb);
}
