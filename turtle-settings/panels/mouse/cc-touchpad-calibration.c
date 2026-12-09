/*
 * turtle-settings: touchpad scroll and gesture speed calibration.
 *
 * The user swipes two fingers from the top edge of the touchpad to the
 * bottom edge a few times. Every Wayland client gets two-finger scroll
 * deltas straight from libinput (Mutter passes wl_pointer.axis values
 * through, GTK reports them as GDK_SCROLL_UNIT_SURFACE), already multiplied
 * by the current scroll-speed. Dividing that factor out gives the height of
 * the touchpad in libinput's touchpad scroll units, which are also the units
 * of the unaccelerated swipe-gesture deltas the shell uses (both go through
 * libinput's touchpad_constant_filter, independent of swipe velocity and
 * Pointer Speed). From that one number:
 *
 *  - scroll-speed: one full-pad swipe scrolls about one page
 *    (PAGE_SURFACE_PX logical pixels; deliberately not the monitor height,
 *    so the result doesn't depend on where Settings is);
 *  - touchpad-gesture-speed: one full-pad swipe moves about one workspace
 *    or view (the shell's SwipeTracker counts TOUCHPAD_BASE_HEIGHT units as
 *    one page).
 *
 * See docs/turtle/research/scroll-speed/SUMMARY.md in the shell repo.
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
 */

#include <config.h>

#include <glib/gi18n.h>
#include <math.h>
#include <string.h>

#include "cc-touchpad-calibration.h"

/* One "page" of scrolling, in logical pixels. */
#define PAGE_SURFACE_PX 800.0
/* js/ui/swipeTracker.js TOUCHPAD_BASE_HEIGHT: touchpad units per page. */
#define GESTURE_PAGE_UNITS 300.0

#define SWIPES_NEEDED 3
#define MAX_SWIPES 8
/* About 1 cm of finger travel: anything shorter is a slip or a tap. */
#define MIN_SWIPE_UNITS 100.0
/* Swipes shorter than this fraction of the longest one stopped early. */
#define MIN_SWIPE_FRACTION 0.7
/* More sideways than this (|dx| / |dy|) isn't a top-to-bottom swipe. */
#define MAX_SIDEWAYS_RATIO 0.5

struct _CcTouchpadCalibration {
    AdwDialog parent_instance;

    GtkLabel *progress_label;
    GtkLevelBar *progress_bar;
    GtkLabel *hint_label;

    GSettings *touchpad_settings;

    GtkWidget *capture_root;
    GtkEventController *scroll_controller;

    gboolean in_swipe;
    gboolean swipe_valid;
    double swipe_dx;
    double swipe_dy;
    double swipe_factor;

    double swipes[MAX_SWIPES];
    guint n_swipes;
    gboolean done;
};

G_DEFINE_TYPE (CcTouchpadCalibration, cc_touchpad_calibration, ADW_TYPE_DIALOG)

enum {
    CALIBRATED,
    N_SIGNALS,
};

static guint signals[N_SIGNALS];

static double
clamp_speed (double speed)
{
    if (!isfinite (speed) || speed <= 0)
        return 1.0;
    return CLAMP (speed, CC_TOUCHPAD_SPEED_MIN, CC_TOUCHPAD_SPEED_MAX);
}

/**
 * cc_touchpad_calibration_speeds_for_swipe:
 * @swipe_units: a full-pad swipe in touchpad scroll units (at scroll-speed 1)
 * @scroll_speed: (out): scroll-speed for one page per swipe
 * @gesture_speed: (out): touchpad-gesture-speed for one workspace per swipe
 */
void
cc_touchpad_calibration_speeds_for_swipe (double  swipe_units,
                                          double *scroll_speed,
                                          double *gesture_speed)
{
    *scroll_speed = clamp_speed (PAGE_SURFACE_PX / swipe_units);
    *gesture_speed = clamp_speed (GESTURE_PAGE_UNITS / swipe_units);
}

static void
update_ui (CcTouchpadCalibration *self, const char *hint)
{
    g_autofree char *progress = NULL;
    guint shown = MIN (self->n_swipes + 1, SWIPES_NEEDED);

    /* Translators: the swipe the user is on, e.g. "Swipe 2 of 3" */
    progress = g_strdup_printf (_("Swipe %u of %u"), shown, SWIPES_NEEDED);
    gtk_label_set_label (self->progress_label, progress);
    gtk_level_bar_set_value (self->progress_bar, MIN (self->n_swipes, SWIPES_NEEDED));
    gtk_label_set_label (self->hint_label, hint ? hint : "");
}

static void
restart (CcTouchpadCalibration *self)
{
    self->n_swipes = 0;
    self->in_swipe = FALSE;
    self->done = FALSE;
    update_ui (self, NULL);
}

static void
finish (CcTouchpadCalibration *self, double swipe_units)
{
    double scroll_speed, gesture_speed;

    cc_touchpad_calibration_speeds_for_swipe (swipe_units, &scroll_speed, &gesture_speed);
    g_debug ("touchpad calibration: full swipe %.1f units -> scroll %.3f, gestures %.3f",
             swipe_units, scroll_speed, gesture_speed);

    self->done = TRUE;
    g_signal_emit (self, signals[CALIBRATED], 0, scroll_speed, gesture_speed);
    adw_dialog_close (ADW_DIALOG (self));
}

/* With enough swipes, drops the ones that stopped early and averages the
 * rest. Returns FALSE when they disagree too much to tell yet. */
static gboolean
evaluate (CcTouchpadCalibration *self, double *swipe_units)
{
    double longest = 0, sum = 0;
    guint kept = 0;

    if (self->n_swipes < SWIPES_NEEDED)
        return FALSE;

    for (guint i = 0; i < self->n_swipes; i++)
        longest = MAX (longest, self->swipes[i]);

    for (guint i = 0; i < self->n_swipes; i++) {
        if (self->swipes[i] >= MIN_SWIPE_FRACTION * longest) {
            sum += self->swipes[i];
            kept++;
        }
    }

    if (kept < SWIPES_NEEDED - 1)
        return FALSE;

    *swipe_units = sum / kept;
    return TRUE;
}

static void
add_swipe (CcTouchpadCalibration *self, double units)
{
    double swipe_units;

    if (self->n_swipes == MAX_SWIPES) {
        memmove (self->swipes, self->swipes + 1, (MAX_SWIPES - 1) * sizeof (double));
        self->n_swipes--;
    }
    self->swipes[self->n_swipes++] = units;

    if (evaluate (self, &swipe_units)) {
        finish (self, swipe_units);
        return;
    }

    update_ui (self, self->n_swipes >= SWIPES_NEEDED
                     ? _("Those swipes were different lengths. Swipe once more, from edge to edge.")
                     : NULL);
}

static double
current_scroll_factor (CcTouchpadCalibration *self)
{
    if (!self->touchpad_settings)
        return 1.0;
    return clamp_speed (g_settings_get_double (self->touchpad_settings, "scroll-speed"));
}

static gboolean
is_touchpad_surface_scroll (GtkEventControllerScroll *controller)
{
    GdkDevice *device;

    if (gtk_event_controller_scroll_get_unit (controller) != GDK_SCROLL_UNIT_SURFACE)
        return FALSE;

    device = gtk_event_controller_get_current_event_device (GTK_EVENT_CONTROLLER (controller));
    return device && gdk_device_get_source (device) == GDK_SOURCE_TOUCHPAD;
}

static void
on_scroll_begin (GtkEventControllerScroll *controller, CcTouchpadCalibration *self)
{
    if (self->done)
        return;

    self->in_swipe = TRUE;
    self->swipe_valid = TRUE;
    self->swipe_dx = 0;
    self->swipe_dy = 0;
    /* What the shell multiplied this swipe's deltas by. */
    self->swipe_factor = current_scroll_factor (self);
}

static gboolean
on_scroll (GtkEventControllerScroll *controller, double dx, double dy, CcTouchpadCalibration *self)
{
    if (self->done || !self->in_swipe)
        return GDK_EVENT_STOP;

    if (!is_touchpad_surface_scroll (controller)) {
        self->swipe_valid = FALSE;
        return GDK_EVENT_STOP;
    }

    /* Signed, so a swipe that turns back counts what's left. */
    self->swipe_dx += dx;
    self->swipe_dy += dy;
    return GDK_EVENT_STOP;
}

static void
on_scroll_end (GtkEventControllerScroll *controller, CcTouchpadCalibration *self)
{
    double units;

    if (self->done || !self->in_swipe)
        return;
    self->in_swipe = FALSE;

    if (!self->swipe_valid) {
        update_ui (self, _("Use two fingers on the touchpad, not a mouse wheel."));
        return;
    }

    units = fabs (self->swipe_dy) / self->swipe_factor;

    if (units < MIN_SWIPE_UNITS) {
        update_ui (self, _("That swipe was too short. Start at the very top edge and go to the very bottom."));
        return;
    }

    if (fabs (self->swipe_dx) > MAX_SIDEWAYS_RATIO * fabs (self->swipe_dy)) {
        update_ui (self, _("Swipe straight down, from the top edge to the bottom edge."));
        return;
    }

    add_swipe (self, units);
}

static void
on_restart_clicked_cb (CcTouchpadCalibration *self)
{
    restart (self);
}

/* Scrolls anywhere in the window count, and nothing under them scrolls:
 * the controller sits on the toplevel in the capture phase. */
static void
on_map_cb (GtkWidget *widget)
{
    CcTouchpadCalibration *self = CC_TOUCHPAD_CALIBRATION (widget);
    GtkEventController *controller;

    if (self->capture_root)
        return;

    controller = gtk_event_controller_scroll_new (GTK_EVENT_CONTROLLER_SCROLL_BOTH_AXES);
    gtk_event_controller_set_propagation_phase (controller, GTK_PHASE_CAPTURE);
    g_signal_connect (controller, "scroll-begin", G_CALLBACK (on_scroll_begin), self);
    g_signal_connect (controller, "scroll", G_CALLBACK (on_scroll), self);
    g_signal_connect (controller, "scroll-end", G_CALLBACK (on_scroll_end), self);

    self->capture_root = GTK_WIDGET (gtk_widget_get_root (widget));
    g_object_add_weak_pointer (G_OBJECT (self->capture_root), (gpointer *) &self->capture_root);
    gtk_widget_add_controller (self->capture_root, controller);
    self->scroll_controller = controller;
}

static void
on_unmap_cb (GtkWidget *widget)
{
    CcTouchpadCalibration *self = CC_TOUCHPAD_CALIBRATION (widget);

    if (self->capture_root) {
        gtk_widget_remove_controller (self->capture_root, self->scroll_controller);
        g_object_remove_weak_pointer (G_OBJECT (self->capture_root), (gpointer *) &self->capture_root);
    }
    self->capture_root = NULL;
    self->scroll_controller = NULL;
    self->in_swipe = FALSE;
}

static void
cc_touchpad_calibration_dispose (GObject *object)
{
    CcTouchpadCalibration *self = CC_TOUCHPAD_CALIBRATION (object);

    on_unmap_cb (GTK_WIDGET (self));
    g_clear_object (&self->touchpad_settings);

    G_OBJECT_CLASS (cc_touchpad_calibration_parent_class)->dispose (object);
}

static void
cc_touchpad_calibration_class_init (CcTouchpadCalibrationClass *klass)
{
    GObjectClass *object_class = G_OBJECT_CLASS (klass);
    GtkWidgetClass *widget_class = GTK_WIDGET_CLASS (klass);

    object_class->dispose = cc_touchpad_calibration_dispose;

    /**
     * CcTouchpadCalibration::calibrated:
     * @scroll_speed: the new scroll-speed
     * @gesture_speed: the new touchpad-gesture-speed
     *
     * Emitted once enough good swipes were measured, right before the
     * dialog closes. Nothing is written to settings by the dialog itself.
     */
    signals[CALIBRATED] = g_signal_new ("calibrated",
                                        G_TYPE_FROM_CLASS (klass),
                                        G_SIGNAL_RUN_LAST,
                                        0, NULL, NULL, NULL,
                                        G_TYPE_NONE, 2,
                                        G_TYPE_DOUBLE, G_TYPE_DOUBLE);

    gtk_widget_class_set_template_from_resource (widget_class,
                                                 "/org/gnome/control-center/mouse/cc-touchpad-calibration.ui");

    gtk_widget_class_bind_template_child (widget_class, CcTouchpadCalibration, progress_label);
    gtk_widget_class_bind_template_child (widget_class, CcTouchpadCalibration, progress_bar);
    gtk_widget_class_bind_template_child (widget_class, CcTouchpadCalibration, hint_label);

    gtk_widget_class_bind_template_callback (widget_class, on_map_cb);
    gtk_widget_class_bind_template_callback (widget_class, on_unmap_cb);
    gtk_widget_class_bind_template_callback (widget_class, on_restart_clicked_cb);
}

static void
cc_touchpad_calibration_init (CcTouchpadCalibration *self)
{
    GSettingsSchemaSource *source;
    g_autoptr (GSettingsSchema) schema = NULL;

    gtk_widget_init_template (GTK_WIDGET (self));

    source = g_settings_schema_source_get_default ();
    if (source)
        schema = g_settings_schema_source_lookup (source, "org.gnome.desktop.peripherals.touchpad", TRUE);
    if (schema && g_settings_schema_has_key (schema, "scroll-speed"))
        self->touchpad_settings = g_settings_new ("org.gnome.desktop.peripherals.touchpad");

    restart (self);
}

CcTouchpadCalibration *
cc_touchpad_calibration_new (void)
{
    return g_object_new (CC_TYPE_TOUCHPAD_CALIBRATION, NULL);
}
