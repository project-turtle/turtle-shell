/* cc-display-settings.c
 *
 * Copyright (C) 2007, 2008, 2018, 2019  Red Hat, Inc.
 * Copyright (C) 2013 Intel, Inc.
 *
 * Written by: Benjamin Berg <bberg@redhat.com>
 *
 * This program is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation; either version 2, or (at your option)
 * any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program; if not, see <http://www.gnu.org/licenses/>.
 */

#include "cc-display-settings.h"
#include "cc-display-config-manager.h"
#include "cc-display-config.h"
#include "cc-display-info.h"
#include "cc-display-panel.h"
#include "cc-turtle-choice-row.h"
#include <float.h>
#include <gio/gio.h>
#include <glib/gi18n.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

#define PICTURES "/org/gnome/control-center/display/assets/"

/* Below this peak brightness, HDR tends to look flatter than Standard. */
#define DIM_HDR_NITS 600

struct _CcDisplaySettings {
    GtkBox object;

    CcDisplayPanel *panel;

    gboolean updating;
    gboolean collapsed;
    gboolean multimonitor;
    guint idle_udpate_id;

    gboolean has_accelerometer;
    CcDisplayConfig *config;
    CcDisplayMonitor *selected_output;
    GSettings *touchscreen_settings;

    GListStore *refresh_rate_list;
    GListStore *resolution_list;
    GListModel *scale_list;

    GtkWidget *enabled_listbox;
    AdwSwitchRow *enabled_row;
    AdwSwitchRow *primary_row;
    GtkWidget *size_group;
    GtkWidget *resolution_row;
    GtkWidget *scale_combo_row;
    GtkWidget *rotation_group;
    AdwSwitchRow *auto_orientation_row;
    CcTurtleChoiceRow *orientation_row;
    GtkWidget *motion_group;
    GtkWidget *refresh_rate_row;
    AdwSwitchRow *variable_refresh_rate_row;
    AdwPreferencesGroup *color_group;
    CcTurtleChoiceRow *color_mode_row;
    GtkWidget *demo_row;
    GtkWidget *advanced_group;
    AdwSwitchRow *underscanning_row;

    /* The color modes offered by color_mode_row, in its order. */
    CcDisplayColorMode color_modes[3];
    guint n_color_modes;
};

/* The rotation picker's options, in order. Mutter's 90° is GNOME's
 * "Portrait Right": the display is turned right (clockwise), so its top is
 * on the right. */
static const struct {
    CcDisplayRotation rotation;
    CcDisplayRotation flipped; /* shown as the same option */
    const char *title;
    const char *picture;
} ROTATIONS[] = {
    { CC_DISPLAY_ROTATION_NONE, CC_DISPLAY_ROTATION_180_FLIPPED, N_("_Normal"), PICTURES "rotation-normal.svg" },
    { CC_DISPLAY_ROTATION_270, CC_DISPLAY_ROTATION_90_FLIPPED, N_("Turned _Left"), PICTURES "rotation-left.svg" },
    { CC_DISPLAY_ROTATION_90, CC_DISPLAY_ROTATION_270_FLIPPED, N_("Turned R_ight"), PICTURES "rotation-right.svg" },
    { CC_DISPLAY_ROTATION_180, CC_DISPLAY_ROTATION_FLIPPED, N_("_Upside Down"), PICTURES "rotation-upside-down.svg" },
};

typedef struct _CcDisplaySettings CcDisplaySettings;

enum {
    PROP_0,
    PROP_HAS_ACCELEROMETER,
    PROP_CONFIG,
    PROP_SELECTED_OUTPUT,
    PROP_LAST
};

G_DEFINE_FINAL_TYPE (CcDisplaySettings, cc_display_settings, GTK_TYPE_BOX)

static GParamSpec *props[PROP_LAST];

static gboolean
show_auto_rotate_row (CcDisplaySettings *self)
{
    return self->has_accelerometer && self->selected_output && cc_display_monitor_is_builtin (self->selected_output);
}

static void
on_auto_orientation_changed_cb (CcDisplaySettings *self)
{
    gboolean auto_rotate = show_auto_rotate_row (self) && adw_switch_row_get_active (self->auto_orientation_row);

    /* We don't allow changing orientation when "Auto Rotate" is ON. */
    gtk_widget_set_sensitive (GTK_WIDGET (self->orientation_row), !auto_rotate);
}

static gboolean
should_show_rotation (CcDisplaySettings *self)
{
    return cc_display_monitor_supports_rotation (self->selected_output, CC_DISPLAY_ROTATION_90 | CC_DISPLAY_ROTATION_180
                                                                            | CC_DISPLAY_ROTATION_270);
}

static const gchar *
make_aspect_string (gint width, gint height)
{
    int ratio;
    const gchar *aspect = NULL;

    /* We use a number of Unicode characters below:
     * ∶ is U+2236 RATIO
     *   is U+2009 THIN SPACE,
     * × is U+00D7 MULTIPLICATION SIGN
     */
    if (width && height) {
        if (width > height)
            ratio = width * 10 / height;
        else
            ratio = height * 10 / width;

        switch (ratio) {
        case 13:
            aspect = "4∶3";
            break;
        case 16:
            aspect = "16∶10";
            break;
        case 17:
            aspect = "16∶9";
            break;
        case 23:
            aspect = "21∶9";
            break;
        case 35:
            aspect = "32∶9";
            break;
        case 12:
            aspect = "5∶4";
            break;
            /* This catches 1.5625 as well (1600x1024) when maybe it shouldn't. */
        case 15:
            aspect = "3∶2";
            break;
        case 18:
            aspect = "9∶5";
            break;
        case 10:
            aspect = "1∶1";
            break;
        }
    }

    return aspect;
}

static gchar *
make_refresh_rate_string (CcDisplayMode *mode)
{
    return g_strdup_printf (_("%.2lf Hz"), cc_display_mode_get_freq_f (mode));
}

static gchar *
make_resolution_string (CcDisplayMode *mode)
{
    const char *interlaced;
    const char *aspect;
    int width, height;

    cc_display_mode_get_resolution (mode, &width, &height);
    aspect = make_aspect_string (width, height);
    interlaced = cc_display_mode_is_interlaced (mode) ? "i" : "";

    if (aspect != NULL)
        return g_strdup_printf ("%d × %d%s (%s)", width, height, interlaced, aspect);
    else
        return g_strdup_printf ("%d × %d%s", width, height, interlaced);
}

static gchar *
make_scale_string (gdouble scale, gboolean recommended)
{
    if (recommended)
        /* Translators: a display scale, such as "200 % (Recommended)" */
        return g_strdup_printf (_("%d %% (Recommended)"), (int) (scale * 100));
    return g_strdup_printf ("%d %%", (int) (scale * 100));
}

static guint
rotation_index (CcDisplayRotation rotation)
{
    for (guint i = 0; i < G_N_ELEMENTS (ROTATIONS); i++) {
        if (ROTATIONS[i].rotation == rotation || ROTATIONS[i].flipped == rotation)
            return i;
    }
    return 0;
}

static int
count_active_monitors (CcDisplayConfig *config)
{
    int n = 0;

    for (GList *l = cc_display_config_get_monitors (config); l; l = l->next) {
        if (cc_display_monitor_is_active (l->data))
            n++;
    }
    return n;
}

/* The color modes worth offering, Standard first. */
static guint
offered_color_modes (CcDisplayMonitor *output, CcDisplayColorMode modes[3])
{
    guint n = 0;

    modes[n++] = CC_DISPLAY_COLOR_MODE_DEFAULT;
    if (cc_display_monitor_offers_wide_color (output))
        modes[n++] = CC_DISPLAY_COLOR_MODE_SDR_NATIVE;
    if (cc_display_monitor_supports_color_mode (output, CC_DISPLAY_COLOR_MODE_BT2100))
        modes[n++] = CC_DISPLAY_COLOR_MODE_BT2100;
    return n;
}

static void
sync_color_modes (CcDisplaySettings *self)
{
    CcDisplayColorMode modes[3];
    CcDisplayColorMode current = cc_display_monitor_get_color_mode (self->selected_output);
    const CcDisplayInfo *info = cc_display_info_get (self->selected_output);
    g_autofree char *description = NULL;
    guint n = offered_color_modes (self->selected_output, modes);
    guint i;

    if (n != self->n_color_modes || memcmp (modes, self->color_modes, n * sizeof (*modes)) != 0) {
        memcpy (self->color_modes, modes, n * sizeof (*modes));
        self->n_color_modes = n;

        cc_turtle_choice_row_remove_all (self->color_mode_row);
        for (i = 0; i < n; i++) {
            switch (modes[i]) {
            case CC_DISPLAY_COLOR_MODE_DEFAULT:
                cc_turtle_choice_row_add_option (self->color_mode_row, _("_Standard"),
                                                 _("Right for everyday use"), PICTURES "color-standard.svg");
                break;
            case CC_DISPLAY_COLOR_MODE_SDR_NATIVE:
                cc_turtle_choice_row_add_option (self->color_mode_row, _("_Wide Color"),
                                                 _("Richer colors in photos and videos"),
                                                 PICTURES "color-wide.svg");
                break;
            case CC_DISPLAY_COLOR_MODE_BT2100:
                cc_turtle_choice_row_add_option (self->color_mode_row, _("_HDR"),
                                                 _("Bright highlights in HDR videos and games"),
                                                 PICTURES "color-hdr.svg");
                break;
            default:
                g_assert_not_reached ();
            }
        }
    }

    for (i = 0; i < n; i++) {
        if (modes[i] == current)
            cc_turtle_choice_row_set_selected (self->color_mode_row, i);
    }

    gtk_widget_set_visible (GTK_WIDGET (self->color_group), n > 1);

    if (info != NULL && info->max_luminance > 0 && info->max_luminance < DIM_HDR_NITS
        && cc_display_monitor_supports_color_mode (self->selected_output, CC_DISPLAY_COLOR_MODE_BT2100))
        description = g_strdup_printf (_("This display's HDR only reaches about %d nits, so HDR may look dimmer "
                                         "and flatter than Standard. Try both."),
                                       (int) round (info->max_luminance));
    adw_preferences_group_set_description (self->color_group, description);
}

static double
max_variable_freq (CcDisplayMonitor *output, int width, int height)
{
    double max = 0;

    for (GList *l = cc_display_monitor_get_modes (output); l; l = l->next) {
        CcDisplayMode *mode = l->data;
        int w, h;

        cc_display_mode_get_resolution (mode, &w, &h);
        if (w == width && h == height && cc_display_mode_get_refresh_rate_mode (mode) == MODE_REFRESH_RATE_MODE_VARIABLE)
            max = MAX (max, cc_display_mode_get_freq_f (mode));
    }
    return max;
}

static char *
make_smooth_motion_string (CcDisplayMonitor *output, int width, int height)
{
    int min_freq = cc_display_monitor_get_min_freq (output);
    double max_freq = max_variable_freq (output, width, height);

    if (min_freq > 0 && max_freq > 0)
        return g_strdup_printf (_("Lets games and videos set the pace, for less stutter and tearing. "
                                  "Works from %d to %d Hz."),
                                min_freq, (int) round (max_freq));
    return g_strdup (_("Lets games and videos set the pace, for less stutter and tearing"));
}

static gint
sort_modes_by_area_desc (CcDisplayMode *a, CcDisplayMode *b)
{
    gint wa, ha, wb, hb;
    gint res;

    cc_display_mode_get_resolution (a, &wa, &ha);
    cc_display_mode_get_resolution (b, &wb, &hb);

    /* Sort first by width, then height.
     * We used to sort by area, but that can be confusing. */
    res = wb - wa;
    if (res)
        return res;
    return hb - ha;
}

static gint
sort_modes_by_refresh_rate_desc (CcDisplayMode *a, CcDisplayMode *b, void *user_data)
{
    if (cc_display_mode_get_refresh_rate_mode (a) != cc_display_mode_get_refresh_rate_mode (b)) {
        if (cc_display_mode_get_refresh_rate_mode (a) == MODE_REFRESH_RATE_MODE_VARIABLE)
            return -1;
        else
            return 1;
    }

    double delta = (cc_display_mode_get_freq_f (b) - cc_display_mode_get_freq_f (a)) * 1000.;

    return delta;
}

static gboolean
cc_display_settings_rebuild_ui (CcDisplaySettings *self)
{
    g_autolist(CcDisplayMode) clone_modes = NULL;
    GList *modes;
    GList *item;
    gint width, height;
    CcDisplayMode *current_mode;
    g_autoptr(GArray) scales = NULL;
    gint i;

    self->idle_udpate_id = 0;

    if (!self->config || !self->selected_output) {
        gtk_widget_set_visible (self->enabled_listbox, FALSE);
        gtk_widget_set_visible (self->size_group, FALSE);
        gtk_widget_set_visible (self->rotation_group, FALSE);
        gtk_widget_set_visible (self->motion_group, FALSE);
        gtk_widget_set_visible (GTK_WIDGET (self->color_group), FALSE);
        gtk_widget_set_visible (self->advanced_group, FALSE);

        return G_SOURCE_REMOVE;
    }

    g_object_freeze_notify ((GObject *) self->enabled_row);
    g_object_freeze_notify ((GObject *) self->primary_row);
    g_object_freeze_notify ((GObject *) self->orientation_row);
    g_object_freeze_notify ((GObject *) self->refresh_rate_row);
    g_object_freeze_notify ((GObject *) self->variable_refresh_rate_row);
    g_object_freeze_notify ((GObject *) self->resolution_row);
    g_object_freeze_notify ((GObject *) self->scale_combo_row);
    g_object_freeze_notify ((GObject *) self->color_mode_row);
    g_object_freeze_notify ((GObject *) self->underscanning_row);

    cc_display_monitor_get_geometry (self->selected_output, NULL, NULL, &width, &height);

    gtk_widget_set_visible (GTK_WIDGET (self->auto_orientation_row), show_auto_rotate_row (self));

    /* Selecte the first mode we can find if the monitor is disabled. */
    current_mode = cc_display_monitor_get_mode (self->selected_output);
    if (current_mode == NULL)
        current_mode = cc_display_monitor_get_preferred_mode (self->selected_output);
    if (current_mode == NULL) {
        modes = cc_display_monitor_get_modes (self->selected_output);
        /* Lets assume that a monitor always has at least one mode. */
        g_assert (modes);
        current_mode = CC_DISPLAY_MODE (modes->data);
    }

    /* Enabled Switch */
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (self->enabled_row),
                                   cc_display_monitor_get_ui_name (self->selected_output));
    adw_switch_row_set_active (self->enabled_row, cc_display_monitor_is_active (self->selected_output));
    /* Make Enable Row insensitive if this is the last display available. */
    gtk_widget_set_sensitive (GTK_WIDGET (self->enabled_row),
                              cc_display_config_count_useful_monitors (self->config) != 1
                                  || !cc_display_monitor_is_useful (self->selected_output));

    /* The main display can't be switched off here: pick another one instead. */
    gtk_widget_set_visible (GTK_WIDGET (self->primary_row),
                            self->multimonitor && cc_display_monitor_is_active (self->selected_output)
                                && count_active_monitors (self->config) > 1);
    adw_switch_row_set_active (self->primary_row, cc_display_monitor_is_primary (self->selected_output));
    gtk_widget_set_sensitive (GTK_WIDGET (self->primary_row), !cc_display_monitor_is_primary (self->selected_output));

    gtk_widget_set_visible (self->rotation_group, should_show_rotation (self));
    if (should_show_rotation (self))
        cc_turtle_choice_row_set_selected (self->orientation_row,
                                           rotation_index (cc_display_monitor_get_rotation (self->selected_output)));

    /* Sync orientation row sensitivity with Auto Rotate setting. */
    on_auto_orientation_changed_cb (self);

    /* Only show refresh rate if we are not in cloning mode. */
    if (!cc_display_config_is_cloning (self->config)) {
        GList *item;
        gdouble current_freq;
        CcDisplayModeRefreshRateMode current_refresh_rate_mode;
        gboolean has_variable_refresh_rate_modes = FALSE;
        g_autofree char *smooth_motion = NULL;

        current_freq = cc_display_mode_get_freq_f (current_mode);
        current_refresh_rate_mode = cc_display_mode_get_refresh_rate_mode (current_mode);

        modes = cc_display_monitor_get_modes (self->selected_output);

        g_list_store_remove_all (self->refresh_rate_list);

        for (item = modes; item != NULL; item = item->next) {
            gint w, h;
            guint new;
            CcDisplayMode *mode = CC_DISPLAY_MODE (item->data);
            CcDisplayModeRefreshRateMode refresh_rate_mode;

            cc_display_mode_get_resolution (mode, &w, &h);
            if (w != width || h != height)
                continue;

            refresh_rate_mode = cc_display_mode_get_refresh_rate_mode (mode);

            if (refresh_rate_mode == MODE_REFRESH_RATE_MODE_VARIABLE)
                has_variable_refresh_rate_modes = TRUE;

            if (current_refresh_rate_mode != refresh_rate_mode)
                continue;

            /* At some point we used to filter very close resolutions,
             * but we don't anymore these days.
             */
            new = g_list_store_insert_sorted (self->refresh_rate_list, mode,
                                              (GCompareDataFunc) sort_modes_by_refresh_rate_desc, NULL);

            if (current_freq != cc_display_mode_get_freq_f (mode))
                continue;

            adw_combo_row_set_selected (ADW_COMBO_ROW (self->refresh_rate_row), new);
        }

        adw_switch_row_set_active (self->variable_refresh_rate_row,
                                   current_refresh_rate_mode == MODE_REFRESH_RATE_MODE_VARIABLE);
        gtk_widget_set_sensitive (GTK_WIDGET (self->variable_refresh_rate_row), has_variable_refresh_rate_modes);
        gtk_widget_set_visible (GTK_WIDGET (self->variable_refresh_rate_row),
                                cc_display_monitor_supports_variable_refresh_rate (self->selected_output));
        smooth_motion = make_smooth_motion_string (self->selected_output, width, height);
        adw_action_row_set_subtitle (ADW_ACTION_ROW (self->variable_refresh_rate_row), smooth_motion);

        gtk_widget_set_visible (self->motion_group, TRUE);
    } else {
        gtk_widget_set_visible (self->motion_group, FALSE);
    }

    /* Resolutions are always shown. */
    gtk_widget_set_visible (self->size_group, TRUE);
    if (cc_display_config_is_cloning (self->config)) {
        clone_modes = cc_display_config_generate_cloning_modes (self->config);
        modes = clone_modes;
    } else {
        modes = cc_display_monitor_get_modes (self->selected_output);
    }

    g_list_store_remove_all (self->resolution_list);
    g_list_store_append (self->resolution_list, current_mode);
    adw_combo_row_set_selected (ADW_COMBO_ROW (self->resolution_row), 0);
    for (item = modes; item != NULL; item = item->next) {
        gint ins;
        gint w, h;
        CcDisplayMode *mode = CC_DISPLAY_MODE (item->data);

        cc_display_mode_get_resolution (mode, &w, &h);

        /* Find the appropriate insertion point. */
        for (ins = 0; ins < g_list_model_get_n_items (G_LIST_MODEL (self->resolution_list)); ins++) {
            g_autoptr(CcDisplayMode) m = NULL;
            gint cmp;

            m = g_list_model_get_item (G_LIST_MODEL (self->resolution_list), ins);

            cmp = sort_modes_by_area_desc (mode, m);
            /* Next item is smaller, insert at this point. */
            if (cmp < 0)
                break;

            /* Don't insert if it is already in the list */
            if (cmp == 0) {
                ins = -1;
                break;
            }
        }

        if (ins >= 0)
            g_list_store_insert (self->resolution_list, ins, mode);
    }

    /* Scale row is usually shown. */
    gtk_string_list_splice (GTK_STRING_LIST (self->scale_list), 0, g_list_model_get_n_items (self->scale_list), NULL);
    scales = cc_display_mode_get_supported_scales (current_mode);
    for (i = 0; i < scales->len; i++) {
        g_autofree gchar *scale_str = NULL;
        g_autoptr(GObject) value_object = NULL;
        double scale = g_array_index (scales, double, i);

        scale_str = make_scale_string (scale,
                                       cc_display_same_scale (scale, cc_display_mode_get_preferred_scale (current_mode)));
        gtk_string_list_append (GTK_STRING_LIST (self->scale_list), scale_str);
        value_object = g_list_model_get_item (self->scale_list, i);
        g_object_set_data_full (G_OBJECT (value_object), "scale", g_memdup2 (&scale, sizeof (double)), g_free);
        if (cc_display_same_scale (scale, cc_display_monitor_get_scale (self->selected_output)))
            adw_combo_row_set_selected (ADW_COMBO_ROW (self->scale_combo_row),
                                        g_list_model_get_n_items (G_LIST_MODEL (self->scale_list)) - 1);
    }
    gtk_widget_set_visible (self->scale_combo_row, scales->len > 1);

    sync_color_modes (self);

    gtk_widget_set_visible (self->advanced_group, cc_display_monitor_supports_underscanning (self->selected_output)
                                                      && !cc_display_config_is_cloning (self->config));
    adw_switch_row_set_active (self->underscanning_row, cc_display_monitor_get_underscanning (self->selected_output));

    self->updating = TRUE;
    g_object_thaw_notify ((GObject *) self->enabled_row);
    g_object_thaw_notify ((GObject *) self->primary_row);
    g_object_thaw_notify ((GObject *) self->orientation_row);
    g_object_thaw_notify ((GObject *) self->refresh_rate_row);
    g_object_thaw_notify ((GObject *) self->variable_refresh_rate_row);
    g_object_thaw_notify ((GObject *) self->resolution_row);
    g_object_thaw_notify ((GObject *) self->scale_combo_row);
    g_object_thaw_notify ((GObject *) self->color_mode_row);
    g_object_thaw_notify ((GObject *) self->underscanning_row);
    self->updating = FALSE;

    return G_SOURCE_REMOVE;
}

static void
on_output_changed_cb (CcDisplaySettings *self, GParamSpec *pspec, CcDisplayMonitor *output)
{
    /* Do this frmo an idle handler, because otherwise we may create an
     * infinite loop triggering the notify::selected-index from the
     * combo rows. */
    if (self->idle_udpate_id)
        return;

    self->idle_udpate_id = g_idle_add ((GSourceFunc) cc_display_settings_rebuild_ui, self);
}

static void
on_enabled_row_active_changed_cb (CcDisplaySettings *self)
{
    if (self->updating)
        return;

    cc_display_monitor_set_active (self->selected_output, adw_switch_row_get_active (self->enabled_row));

    g_signal_emit_by_name (G_OBJECT (self), "updated", self->selected_output);
}

static void
on_primary_row_active_changed_cb (CcDisplaySettings *self)
{
    if (self->updating || !adw_switch_row_get_active (self->primary_row))
        return;

    cc_display_monitor_set_primary (self->selected_output, TRUE);

    g_signal_emit_by_name (G_OBJECT (self), "updated", self->selected_output);
}

static void
on_orientation_selection_changed_cb (CcDisplaySettings *self)
{
    guint idx;

    if (self->updating || !self->selected_output)
        return;

    idx = cc_turtle_choice_row_get_selected (self->orientation_row);
    if (idx >= G_N_ELEMENTS (ROTATIONS))
        return;

    cc_display_monitor_set_rotation (self->selected_output, ROTATIONS[idx].rotation);

    g_signal_emit_by_name (G_OBJECT (self), "updated", self->selected_output);
}

static void
on_refresh_rate_selection_changed_cb (CcDisplaySettings *self)
{
    gint idx;
    g_autoptr(CcDisplayMode) mode = NULL;

    if (self->updating)
        return;

    idx = adw_combo_row_get_selected (ADW_COMBO_ROW (self->refresh_rate_row));
    mode = g_list_model_get_item (G_LIST_MODEL (self->refresh_rate_list), idx);

    if (!mode)
        return;

    cc_display_monitor_set_mode (self->selected_output, mode);

    g_signal_emit_by_name (G_OBJECT (self), "updated", self->selected_output);
}

static void
on_variable_refresh_rate_active_changed_cb (CcDisplaySettings *self)
{
    if (self->updating)
        return;

    if (!adw_switch_row_get_active (self->variable_refresh_rate_row)) {
        cc_display_monitor_set_refresh_rate_mode (self->selected_output, MODE_REFRESH_RATE_MODE_FIXED);
    } else {
        cc_display_monitor_set_refresh_rate_mode (self->selected_output, MODE_REFRESH_RATE_MODE_VARIABLE);
    }

    g_signal_emit_by_name (G_OBJECT (self), "updated", self->selected_output);
}

static void
on_resolution_selection_changed_cb (CcDisplaySettings *self)
{
    gint idx;
    g_autoptr(CcDisplayMode) mode = NULL;

    if (self->updating)
        return;

    idx = adw_combo_row_get_selected (ADW_COMBO_ROW (self->resolution_row));
    mode = g_list_model_get_item (G_LIST_MODEL (self->resolution_list), idx);

    if (!mode)
        return;

    /* This is the only row that can be changed when in cloning mode. */
    if (!cc_display_config_is_cloning (self->config))
        cc_display_monitor_set_mode (self->selected_output, mode);
    else
        cc_display_config_set_mode_on_all_outputs (self->config, mode);

    g_signal_emit_by_name (G_OBJECT (self), "updated", self->selected_output);
}

static void
on_scale_selection_changed_cb (CcDisplaySettings *self)
{
    int idx;
    double scale;
    g_autoptr(GObject) obj = NULL;

    if (self->updating)
        return;

    idx = adw_combo_row_get_selected (ADW_COMBO_ROW (self->scale_combo_row));
    obj = g_list_model_get_item (G_LIST_MODEL (self->scale_list), idx);
    if (!obj)
        return;
    scale = *(gdouble *) g_object_get_data (G_OBJECT (obj), "scale");

    cc_display_monitor_set_scale (self->selected_output, scale);

    g_signal_emit_by_name (G_OBJECT (self), "updated", self->selected_output);
}

static void
on_color_mode_selection_changed_cb (CcDisplaySettings *self)
{
    guint idx;

    if (self->updating || !self->selected_output)
        return;

    idx = cc_turtle_choice_row_get_selected (self->color_mode_row);
    if (idx >= self->n_color_modes)
        return;

    cc_display_monitor_set_color_mode (self->selected_output, self->color_modes[idx]);

    g_signal_emit_by_name (G_OBJECT (self), "updated", self->selected_output);
}

/* See the Difference: the same colors side by side, standard on the left,
 * as rich as Display P3 allows on the right. The picture is a Display P3
 * texture: on a display in Standard mode the right side is clipped to the
 * standard range and both sides look the same. */

static float
srgb_to_linear (float c)
{
    return c <= 0.04045f ? c / 12.92f : powf ((c + 0.055f) / 1.055f, 2.4f);
}

static float
linear_to_srgb (float c)
{
    c = CLAMP (c, 0.0f, 1.0f);
    return c <= 0.0031308f ? c * 12.92f : 1.055f * powf (c, 1.0f / 2.4f) - 0.055f;
}

static GdkTexture *
create_demo_texture (void)
{
    /* Red, orange and green: where wide colors differ the most. */
    static const float colors[][3] = { { 1.0f, 0.0f, 0.0f }, { 1.0f, 0.5f, 0.0f }, { 0.0f, 1.0f, 0.0f } };
    /* Linear sRGB to linear Display P3. */
    static const float srgb_to_p3[3][3] = {
        { 0.8225f, 0.1774f, 0.0000f },
        { 0.0332f, 0.9669f, 0.0000f },
        { 0.0171f, 0.0724f, 0.9108f },
    };
    const int width = 480, row_height = 64, gap = 4;
    const int height = row_height * G_N_ELEMENTS (colors), stride = width * 3;
    g_autoptr(GdkCicpParams) params = gdk_cicp_params_new ();
    g_autoptr(GdkColorState) color_state = NULL;
    g_autoptr(GdkMemoryTextureBuilder) builder = NULL;
    g_autoptr(GBytes) bytes = NULL;
    guint8 *pixels = g_malloc (stride * height);

    for (guint row = 0; row < G_N_ELEMENTS (colors); row++) {
        guint8 standard[3], wide[3];

        for (int i = 0; i < 3; i++) {
            float linear = 0;

            for (int j = 0; j < 3; j++)
                linear += srgb_to_p3[i][j] * srgb_to_linear (colors[row][j]);
            standard[i] = (guint8) roundf (linear_to_srgb (linear) * 255);
            wide[i] = (guint8) roundf (colors[row][i] * 255);
        }

        for (int y = row * row_height; y < (int) (row + 1) * row_height; y++) {
            for (int x = 0; x < width; x++) {
                guint8 *pixel = pixels + y * stride + x * 3;
                const guint8 *color = x < width / 2 ? standard : wide;

                if (abs (x - width / 2) < gap / 2)
                    memset (pixel, 0x20, 3);
                else
                    memcpy (pixel, color, 3);
            }
        }
    }

    /* Display P3: P3 primaries, D65 white, the sRGB transfer function. */
    gdk_cicp_params_set_color_primaries (params, 12);
    gdk_cicp_params_set_transfer_function (params, 13);
    gdk_cicp_params_set_matrix_coefficients (params, 0);
    gdk_cicp_params_set_range (params, GDK_CICP_RANGE_FULL);
    color_state = gdk_cicp_params_build_color_state (params, NULL);

    bytes = g_bytes_new_take (pixels, stride * height);
    builder = gdk_memory_texture_builder_new ();
    gdk_memory_texture_builder_set_bytes (builder, bytes);
    gdk_memory_texture_builder_set_stride (builder, stride);
    gdk_memory_texture_builder_set_width (builder, width);
    gdk_memory_texture_builder_set_height (builder, height);
    gdk_memory_texture_builder_set_format (builder, GDK_MEMORY_R8G8B8);
    if (color_state != NULL)
        gdk_memory_texture_builder_set_color_state (builder, color_state);

    return gdk_memory_texture_builder_build (builder);
}

/* The mode the display is in now, which may not be the one picked here
 * until the change is applied. */
static CcDisplayColorMode
applied_color_mode (CcDisplaySettings *self)
{
    CcDisplayConfigManager *manager = cc_display_panel_get_config_manager (self->panel);
    g_autoptr(CcDisplayConfig) applied = manager ? cc_display_config_manager_get_current (manager) : NULL;
    const char *connector = cc_display_monitor_get_connector_name (self->selected_output);

    for (GList *l = applied ? cc_display_config_get_monitors (applied) : NULL; l; l = l->next) {
        if (g_strcmp0 (cc_display_monitor_get_connector_name (l->data), connector) == 0)
            return cc_display_monitor_get_color_mode (l->data);
    }

    return cc_display_monitor_get_color_mode (self->selected_output);
}

static GtkWidget *
new_dialog (const char *title, GtkWidget *content, int width, int height)
{
    AdwDialog *dialog = adw_dialog_new ();
    GtkWidget *toolbar_view = adw_toolbar_view_new ();

    adw_dialog_set_title (dialog, title);
    adw_dialog_set_content_width (dialog, width);
    if (height > 0)
        adw_dialog_set_content_height (dialog, height);

    adw_toolbar_view_add_top_bar (ADW_TOOLBAR_VIEW (toolbar_view), adw_header_bar_new ());
    adw_toolbar_view_set_content (ADW_TOOLBAR_VIEW (toolbar_view), content);
    adw_dialog_set_child (dialog, toolbar_view);

    return GTK_WIDGET (dialog);
}

static GtkWidget *
new_wrapped_label (const char *text)
{
    GtkWidget *label = gtk_label_new (text);

    gtk_label_set_wrap (GTK_LABEL (label), TRUE);
    gtk_label_set_xalign (GTK_LABEL (label), 0);
    return label;
}

static void
on_demo_row_activated_cb (CcDisplaySettings *self)
{
    g_autoptr(GdkTexture) texture = create_demo_texture ();
    const char *name = cc_display_monitor_get_ui_name (self->selected_output);
    g_autofree char *explanation = NULL;
    g_autofree char *where = NULL;
    GtkWidget *box, *picture, *frame, *captions, *label;

    box = g_object_new (GTK_TYPE_BOX,
                        "orientation", GTK_ORIENTATION_VERTICAL,
                        "spacing", 12,
                        "margin-start", 18, "margin-end", 18,
                        "margin-top", 6, "margin-bottom", 18,
                        NULL);

    picture = gtk_picture_new_for_paintable (GDK_PAINTABLE (texture));
    gtk_picture_set_content_fit (GTK_PICTURE (picture), GTK_CONTENT_FIT_FILL);
    gtk_widget_set_size_request (picture, -1, 192);
    frame = adw_bin_new ();
    adw_bin_set_child (ADW_BIN (frame), picture);
    gtk_widget_set_overflow (frame, GTK_OVERFLOW_HIDDEN);
    gtk_widget_add_css_class (frame, "card");
    gtk_box_append (GTK_BOX (box), frame);

    captions = g_object_new (GTK_TYPE_BOX, "homogeneous", TRUE, NULL);
    label = gtk_label_new (_("Standard Colors"));
    gtk_widget_add_css_class (label, "heading");
    gtk_box_append (GTK_BOX (captions), label);
    label = gtk_label_new (_("Wide Colors"));
    gtk_widget_add_css_class (label, "heading");
    gtk_box_append (GTK_BOX (captions), label);
    gtk_box_append (GTK_BOX (box), captions);

    if (applied_color_mode (self) == CC_DISPLAY_COLOR_MODE_DEFAULT)
        explanation = g_strdup_printf (_("%s is in Standard mode, so both sides look the same. Pick Wide Color "
                                         "or HDR and apply the change to see the difference."),
                                       name);
    else
        explanation = g_strdup_printf (_("The right side uses colors outside the standard range. If it looks "
                                         "richer than the left side, %s is showing wide colors. If both sides "
                                         "look the same, it can't show them."),
                                       name);
    gtk_box_append (GTK_BOX (box), new_wrapped_label (explanation));

    where = g_strdup_printf (_("Move this window to %s to check it."), name);
    label = new_wrapped_label (where);
    gtk_widget_add_css_class (label, "dim-label");
    gtk_widget_set_visible (label, self->multimonitor);
    gtk_box_append (GTK_BOX (box), label);

    adw_dialog_present (ADW_DIALOG (new_dialog (_("See the Difference"), box, 520, -1)), GTK_WIDGET (self));
}

/* About This Display */

static void
add_property_row (AdwPreferencesGroup *group, const char *title, const char *value)
{
    GtkWidget *row;

    if (value == NULL || value[0] == '\0')
        return;

    row = adw_action_row_new ();
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    adw_action_row_set_subtitle (ADW_ACTION_ROW (row), value);
    adw_action_row_set_subtitle_selectable (ADW_ACTION_ROW (row), TRUE);
    gtk_widget_add_css_class (row, "property");
    adw_preferences_group_add (group, row);
}

static void
add_coverage_row (AdwPreferencesGroup *group, const char *title, const char *subtitle, double coverage)
{
    GtkWidget *row = adw_action_row_new ();
    GtkWidget *bar = gtk_level_bar_new_for_interval (0, 1);
    g_autofree char *percent = g_strdup_printf ("%d\u2005%%", (int) round (coverage * 100));
    GtkWidget *label = gtk_label_new (percent);

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    adw_action_row_set_subtitle (ADW_ACTION_ROW (row), subtitle);

    gtk_level_bar_set_value (GTK_LEVEL_BAR (bar), coverage);
    /* No low/high colors: more isn't "good" or "bad" here. */
    gtk_level_bar_remove_offset_value (GTK_LEVEL_BAR (bar), GTK_LEVEL_BAR_OFFSET_LOW);
    gtk_level_bar_remove_offset_value (GTK_LEVEL_BAR (bar), GTK_LEVEL_BAR_OFFSET_HIGH);
    gtk_level_bar_remove_offset_value (GTK_LEVEL_BAR (bar), GTK_LEVEL_BAR_OFFSET_FULL);
    gtk_widget_set_size_request (bar, 120, -1);
    gtk_widget_set_valign (bar, GTK_ALIGN_CENTER);
    gtk_widget_set_hexpand (bar, FALSE);
    adw_action_row_add_suffix (ADW_ACTION_ROW (row), bar);

    gtk_label_set_width_chars (GTK_LABEL (label), 5);
    gtk_label_set_xalign (GTK_LABEL (label), 1);
    gtk_widget_add_css_class (label, "numeric");
    adw_action_row_add_suffix (ADW_ACTION_ROW (row), label);

    adw_preferences_group_add (group, row);
}

static char *
format_nits (double nits)
{
    if (nits < 10)
        /* Translators: brightness, as in "0.05 nits" */
        return g_strdup_printf (_("%.2f nits"), nits);
    /* Translators: brightness, as in "400 nits" */
    return g_strdup_printf (_("%d nits"), (int) round (nits));
}

static void
on_about_row_activated_cb (CcDisplaySettings *self)
{
    CcDisplayMonitor *output = self->selected_output;
    const CcDisplayInfo *info = cc_display_info_get (output);
    CcDisplayMode *preferred = cc_display_monitor_get_preferred_mode (output);
    GtkWidget *page = adw_preferences_page_new ();
    AdwPreferencesGroup *group;
    g_autofree char *size = NULL;
    g_autofree char *best = NULL;
    g_autofree char *fastest = NULL;
    g_autofree char *smooth = NULL;
    double max_freq = 0;
    int w_mm = 0, h_mm = 0;

    /* Brightness: only HDR displays say how bright they get. */
    if (info != NULL && info->max_luminance > 0) {
        g_autofree char *peak = format_nits (info->max_luminance);
        g_autofree char *full = info->max_fall > 0 ? format_nits (info->max_fall) : NULL;
        g_autofree char *black = info->min_luminance > 0 ? format_nits (info->min_luminance) : NULL;

        group = ADW_PREFERENCES_GROUP (adw_preferences_group_new ());
        adw_preferences_group_set_title (group, _("Brightness"));
        adw_preferences_group_set_description (group, _("Measured in nits. Bright HDR TVs reach 1000 nits or more."));
        add_property_row (group, _("Brightest Highlights"), peak);
        add_property_row (group, _("Brightest Full Screen"), full);
        add_property_row (group, _("Darkest Black"), black);
        adw_preferences_page_add (ADW_PREFERENCES_PAGE (page), group);
    }

    if (info != NULL && info->has_primaries) {
        group = ADW_PREFERENCES_GROUP (adw_preferences_group_new ());
        adw_preferences_group_set_title (group, _("Colors It Can Show"));
        adw_preferences_group_set_description (group, _("How much of each range of colors this display covers"));
        add_coverage_row (group, _("Everyday Colors"), _("sRGB, used by most apps and websites"),
                          cc_display_info_get_coverage (info, CC_DISPLAY_GAMUT_SRGB));
        add_coverage_row (group, _("Movie Colors"), _("DCI-P3, used by movies and newer phones"),
                          cc_display_info_get_coverage (info, CC_DISPLAY_GAMUT_DCI_P3));
        add_coverage_row (group, _("HDR Colors"), _("Rec. 2020, used by HDR video"),
                          cc_display_info_get_coverage (info, CC_DISPLAY_GAMUT_BT2020));
        adw_preferences_page_add (ADW_PREFERENCES_PAGE (page), group);
    }

    cc_display_monitor_get_physical_size (output, &w_mm, &h_mm);
    if ((w_mm <= 0 || h_mm <= 0) && info != NULL) {
        w_mm = info->width_cm * 10;
        h_mm = info->height_cm * 10;
    }
    if (w_mm > 0 && h_mm > 0) {
        double inches = sqrt ((double) w_mm * w_mm + (double) h_mm * h_mm) / 25.4;

        if (inches < 20)
            /* Translators: a screen's diagonal, as in "13.3 inches" */
            size = g_strdup_printf (_("%.1f inches"), inches);
        else
            /* Translators: a screen's diagonal, as in "27 inches" */
            size = g_strdup_printf (_("%d inches"), (int) round (inches));
    }

    for (GList *l = cc_display_monitor_get_modes (output); l; l = l->next)
        max_freq = MAX (max_freq, cc_display_mode_get_freq_f (l->data));

    if (preferred != NULL) {
        int width, height;

        cc_display_mode_get_resolution (preferred, &width, &height);
        /* Translators: a resolution and refresh rate, as in "3840 × 2160 at 60 Hz" */
        best = g_strdup_printf (_("%d × %d at %d Hz"), width, height,
                                (int) round (cc_display_mode_get_freq_f (preferred)));
        if (cc_display_monitor_supports_variable_refresh_rate (output)) {
            int min_freq = cc_display_monitor_get_min_freq (output);
            double max_variable = max_variable_freq (output, width, height);

            if (min_freq > 0 && max_variable > 0)
                /* Translators: a range of refresh rates, as in "48–144 Hz" */
                smooth = g_strdup_printf (_("%d–%d Hz"), min_freq, (int) round (max_variable));
            else
                smooth = g_strdup (_("Supported"));
        }
    }
    if (max_freq > 0)
        fastest = g_strdup_printf (_("%d Hz"), (int) round (max_freq));

    group = ADW_PREFERENCES_GROUP (adw_preferences_group_new ());
    adw_preferences_group_set_title (group, _("Details"));
    adw_preferences_group_set_description (group, _("From what the display reports about itself. Some displays "
                                                    "overstate these numbers."));
    add_property_row (group, _("Name"), cc_display_monitor_get_display_name (output));
    add_property_row (group, _("Model"), cc_display_monitor_get_product_name (output));
    add_property_row (group, _("Screen Size"), size);
    add_property_row (group, _("Best Resolution"), best);
    add_property_row (group, _("Fastest Refresh Rate"), fastest);
    add_property_row (group, _("Smooth Motion"), smooth ? smooth : _("Not supported"));
    add_property_row (group, _("HDR"),
                      cc_display_monitor_supports_color_mode (output, CC_DISPLAY_COLOR_MODE_BT2100)
                          ? _("Supported") : _("Not supported"));
    add_property_row (group, _("Connection"),
                      cc_display_connector_type_name (cc_display_monitor_get_connector_name (output)));
    adw_preferences_page_add (ADW_PREFERENCES_PAGE (page), group);

    adw_dialog_present (ADW_DIALOG (new_dialog (_("About This Display"), page, 480, 640)), GTK_WIDGET (self));
}

static void
on_underscanning_row_active_changed_cb (CcDisplaySettings *self)
{
    if (self->updating)
        return;

    cc_display_monitor_set_underscanning (self->selected_output, adw_switch_row_get_active (self->underscanning_row));

    g_signal_emit_by_name (G_OBJECT (self), "updated", self->selected_output);
}

static void
cc_display_settings_get_property (GObject *object, guint prop_id, GValue *value, GParamSpec *pspec)
{
    CcDisplaySettings *self = CC_DISPLAY_SETTINGS (object);

    switch (prop_id) {
    case PROP_HAS_ACCELEROMETER:
        g_value_set_boolean (value, cc_display_settings_get_has_accelerometer (self));
        break;

    case PROP_CONFIG:
        g_value_set_object (value, self->config);
        break;

    case PROP_SELECTED_OUTPUT:
        g_value_set_object (value, self->selected_output);
        break;

    default:
        G_OBJECT_WARN_INVALID_PROPERTY_ID (object, prop_id, pspec);
    }
}

static void
cc_display_settings_set_property (GObject *object, guint prop_id, const GValue *value, GParamSpec *pspec)
{
    CcDisplaySettings *self = CC_DISPLAY_SETTINGS (object);

    switch (prop_id) {
    case PROP_HAS_ACCELEROMETER:
        cc_display_settings_set_has_accelerometer (self, g_value_get_boolean (value));
        break;

    case PROP_CONFIG:
        cc_display_settings_set_config (self, g_value_get_object (value));
        break;

    case PROP_SELECTED_OUTPUT:
        cc_display_settings_set_selected_output (self, g_value_get_object (value));
        break;

    default:
        G_OBJECT_WARN_INVALID_PROPERTY_ID (object, prop_id, pspec);
    }
}

static void
cc_display_settings_finalize (GObject *object)
{
    CcDisplaySettings *self = CC_DISPLAY_SETTINGS (object);

    g_clear_object (&self->config);

    g_clear_object (&self->touchscreen_settings);
    g_clear_object (&self->refresh_rate_list);
    g_clear_object (&self->resolution_list);
    g_clear_object (&self->scale_list);

    g_clear_handle_id (&self->idle_udpate_id, g_source_remove);

    G_OBJECT_CLASS (cc_display_settings_parent_class)->finalize (object);
}

static void
cc_display_settings_class_init (CcDisplaySettingsClass *klass)
{
    GObjectClass *gobject_class = G_OBJECT_CLASS (klass);
    GtkWidgetClass *widget_class = GTK_WIDGET_CLASS (klass);

    gobject_class->finalize = cc_display_settings_finalize;
    gobject_class->get_property = cc_display_settings_get_property;
    gobject_class->set_property = cc_display_settings_set_property;

    g_type_ensure (CC_TYPE_TURTLE_CHOICE_ROW);

    gtk_widget_class_set_template_from_resource (widget_class,
                                                 "/org/gnome/control-center/display/cc-display-settings.ui");

    props[PROP_HAS_ACCELEROMETER] = g_param_spec_boolean (
        "has-accelerometer", NULL, NULL, FALSE, G_PARAM_READWRITE | G_PARAM_EXPLICIT_NOTIFY | G_PARAM_STATIC_STRINGS);

    props[PROP_CONFIG] = g_param_spec_object ("config", NULL, NULL, CC_TYPE_DISPLAY_CONFIG,
                                              G_PARAM_READWRITE | G_PARAM_EXPLICIT_NOTIFY | G_PARAM_STATIC_STRINGS);

    props[PROP_SELECTED_OUTPUT] =
        g_param_spec_object ("selected-output", NULL, NULL, CC_TYPE_DISPLAY_MONITOR,
                             G_PARAM_READWRITE | G_PARAM_EXPLICIT_NOTIFY | G_PARAM_STATIC_STRINGS);

    g_object_class_install_properties (gobject_class, PROP_LAST, props);

    g_signal_new ("updated", CC_TYPE_DISPLAY_SETTINGS, G_SIGNAL_RUN_LAST, 0, NULL, NULL, NULL, G_TYPE_NONE, 1,
                  CC_TYPE_DISPLAY_MONITOR);

    gtk_widget_class_bind_template_child (widget_class, CcDisplaySettings, advanced_group);
    gtk_widget_class_bind_template_child (widget_class, CcDisplaySettings, auto_orientation_row);
    gtk_widget_class_bind_template_child (widget_class, CcDisplaySettings, color_group);
    gtk_widget_class_bind_template_child (widget_class, CcDisplaySettings, color_mode_row);
    gtk_widget_class_bind_template_child (widget_class, CcDisplaySettings, demo_row);
    gtk_widget_class_bind_template_child (widget_class, CcDisplaySettings, enabled_listbox);
    gtk_widget_class_bind_template_child (widget_class, CcDisplaySettings, enabled_row);
    gtk_widget_class_bind_template_child (widget_class, CcDisplaySettings, motion_group);
    gtk_widget_class_bind_template_child (widget_class, CcDisplaySettings, orientation_row);
    gtk_widget_class_bind_template_child (widget_class, CcDisplaySettings, primary_row);
    gtk_widget_class_bind_template_child (widget_class, CcDisplaySettings, refresh_rate_row);
    gtk_widget_class_bind_template_child (widget_class, CcDisplaySettings, resolution_row);
    gtk_widget_class_bind_template_child (widget_class, CcDisplaySettings, rotation_group);
    gtk_widget_class_bind_template_child (widget_class, CcDisplaySettings, scale_combo_row);
    gtk_widget_class_bind_template_child (widget_class, CcDisplaySettings, size_group);
    gtk_widget_class_bind_template_child (widget_class, CcDisplaySettings, underscanning_row);
    gtk_widget_class_bind_template_child (widget_class, CcDisplaySettings, variable_refresh_rate_row);

    gtk_widget_class_bind_template_callback (widget_class, on_auto_orientation_changed_cb);
    gtk_widget_class_bind_template_callback (widget_class, on_enabled_row_active_changed_cb);
    gtk_widget_class_bind_template_callback (widget_class, on_orientation_selection_changed_cb);
    gtk_widget_class_bind_template_callback (widget_class, on_refresh_rate_selection_changed_cb);
    gtk_widget_class_bind_template_callback (widget_class, on_variable_refresh_rate_active_changed_cb);
    gtk_widget_class_bind_template_callback (widget_class, on_resolution_selection_changed_cb);
    gtk_widget_class_bind_template_callback (widget_class, on_scale_selection_changed_cb);
    gtk_widget_class_bind_template_callback (widget_class, on_primary_row_active_changed_cb);
    gtk_widget_class_bind_template_callback (widget_class, on_color_mode_selection_changed_cb);
    gtk_widget_class_bind_template_callback (widget_class, on_demo_row_activated_cb);
    gtk_widget_class_bind_template_callback (widget_class, on_about_row_activated_cb);
    gtk_widget_class_bind_template_callback (widget_class, on_underscanning_row_active_changed_cb);
}

static void
cc_display_settings_init (CcDisplaySettings *self)
{
    GtkExpression *expression;

    gtk_widget_init_template (GTK_WIDGET (self));

    self->touchscreen_settings = g_settings_new ("org.gnome.settings-daemon.peripherals.touchscreen");
    g_settings_bind (self->touchscreen_settings, "orientation-lock", self->auto_orientation_row, "active",
                     G_SETTINGS_BIND_DEFAULT | G_SETTINGS_BIND_INVERT_BOOLEAN);

    self->refresh_rate_list = g_list_store_new (CC_TYPE_DISPLAY_MODE);
    self->resolution_list = g_list_store_new (CC_TYPE_DISPLAY_MODE);
    self->scale_list = G_LIST_MODEL (gtk_string_list_new (NULL));

    self->updating = TRUE;

    for (guint i = 0; i < G_N_ELEMENTS (ROTATIONS); i++)
        cc_turtle_choice_row_add_option (self->orientation_row, _(ROTATIONS[i].title), NULL, ROTATIONS[i].picture);
    adw_combo_row_set_model (ADW_COMBO_ROW (self->scale_combo_row), G_LIST_MODEL (self->scale_list));

    expression =
        gtk_cclosure_expression_new (G_TYPE_STRING, NULL, 0, NULL, G_CALLBACK (make_refresh_rate_string), self, NULL);
    adw_combo_row_set_expression (ADW_COMBO_ROW (self->refresh_rate_row), expression);
    adw_combo_row_set_model (ADW_COMBO_ROW (self->refresh_rate_row), G_LIST_MODEL (self->refresh_rate_list));
    gtk_expression_unref (expression);

    expression =
        gtk_cclosure_expression_new (G_TYPE_STRING, NULL, 0, NULL, G_CALLBACK (make_resolution_string), self, NULL);
    adw_combo_row_set_expression (ADW_COMBO_ROW (self->resolution_row), expression);
    adw_combo_row_set_model (ADW_COMBO_ROW (self->resolution_row), G_LIST_MODEL (self->resolution_list));
    gtk_expression_unref (expression);

    self->updating = FALSE;
}

CcDisplaySettings *
cc_display_settings_new (CcDisplayPanel *panel)
{
    CcDisplaySettings *self;

    self = g_object_new (CC_TYPE_DISPLAY_SETTINGS, NULL);
    self->panel = panel;

    return self;
}

gboolean
cc_display_settings_get_has_accelerometer (CcDisplaySettings *settings)
{
    return settings->has_accelerometer;
}

void
cc_display_settings_set_has_accelerometer (CcDisplaySettings *self, gboolean has_accelerometer)
{
    self->has_accelerometer = has_accelerometer;

    cc_display_settings_rebuild_ui (self);
    g_object_notify_by_pspec (G_OBJECT (self), props[PROP_HAS_ACCELEROMETER]);
}

CcDisplayConfig *
cc_display_settings_get_config (CcDisplaySettings *self)
{
    return self->config;
}

void
cc_display_settings_set_config (CcDisplaySettings *self, CcDisplayConfig *config)
{
    const gchar *signals[] = { "rotation", "mode", "scale", "is-usable", "active", "primary" };
    GList *outputs, *l;
    guint i;

    if (self->config) {
        outputs = cc_display_config_get_monitors (self->config);
        for (l = outputs; l; l = l->next) {
            CcDisplayMonitor *output = l->data;

            g_signal_handlers_disconnect_by_data (output, self);
        }
    }
    g_clear_object (&self->config);

    self->config = g_object_ref (config);

    /* Listen to all the signals */
    if (self->config) {
        outputs = cc_display_config_get_monitors (self->config);
        for (l = outputs; l; l = l->next) {
            CcDisplayMonitor *output = l->data;

            for (i = 0; i < G_N_ELEMENTS (signals); ++i)
                g_signal_connect_object (output, signals[i], G_CALLBACK (on_output_changed_cb), self,
                                         G_CONNECT_SWAPPED);
        }
    }

    cc_display_settings_set_selected_output (self, NULL);

    g_object_notify_by_pspec (G_OBJECT (self), props[PROP_CONFIG]);
}

CcDisplayMonitor *
cc_display_settings_get_selected_output (CcDisplaySettings *self)
{
    return self->selected_output;
}

void
cc_display_settings_set_selected_output (CcDisplaySettings *self, CcDisplayMonitor *output)
{
    self->selected_output = output;

    cc_display_settings_rebuild_ui (self);

    g_object_notify_by_pspec (G_OBJECT (self), props[PROP_SELECTED_OUTPUT]);
}

void
cc_display_settings_refresh_layout (CcDisplaySettings *self, gboolean collapsed)
{
    self->collapsed = collapsed;

    cc_turtle_choice_row_set_compact (self->orientation_row, collapsed);
    cc_turtle_choice_row_set_compact (self->color_mode_row, collapsed);
}

void
cc_display_settings_set_multimonitor (CcDisplaySettings *self, gboolean multimonitor)
{
    self->multimonitor = multimonitor;
    gtk_widget_set_visible (self->enabled_listbox, multimonitor);

    if (multimonitor && self->config && self->selected_output) {
        /* Make Enable Row insensitive if this is the last display available. */
        gtk_widget_set_sensitive (GTK_WIDGET (self->enabled_row),
                                  cc_display_config_count_useful_monitors (self->config) != 1
                                      || !cc_display_monitor_is_useful (self->selected_output));
    }

    if (self->config && self->selected_output)
        gtk_widget_set_visible (GTK_WIDGET (self->primary_row),
                                multimonitor && cc_display_monitor_is_active (self->selected_output)
                                    && count_active_monitors (self->config) > 1);

    if (!multimonitor)
        adw_switch_row_set_active (self->enabled_row, TRUE);
}
