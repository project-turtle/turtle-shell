/* cc-bluetooth-ring.c
 *
 * turtle-shell: see cc-bluetooth-ring.h.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-bluetooth-ring.h"
#include "cc-bluetooth-store.h"

#include <math.h>

#define RING_SIZE 52
#define ICON_SIZE 20
#define THICKNESS 4

struct _CcBluetoothRing {
    GtkWidget parent_instance;

    GtkWidget *icon;
    int level;
    gboolean charging;
};

G_DEFINE_FINAL_TYPE (CcBluetoothRing, cc_bluetooth_ring, GTK_TYPE_WIDGET)

/* A bolt in a dot of the ring's color, on the ring's lower right. */
static void
draw_bolt (cairo_t *cr, const GdkRGBA *color, double radius)
{
    static const double bolt[][2] = { { 9, 2.5 }, { 4, 9 }, { 7.4, 9 }, { 6.6, 13.5 }, { 12, 7 }, { 8.6, 7 } };
    double size = 18;
    double at = radius * M_SQRT1_2;

    /* A gap between the dot and the ring. */
    cairo_set_operator (cr, CAIRO_OPERATOR_CLEAR);
    cairo_arc (cr, at, at, size / 2 + 2, 0, 2 * G_PI);
    cairo_fill (cr);
    cairo_set_operator (cr, CAIRO_OPERATOR_OVER);

    gdk_cairo_set_source_rgba (cr, color);
    cairo_arc (cr, at, at, size / 2, 0, 2 * G_PI);
    cairo_fill (cr);

    /* The bolt, on a 16 px grid scaled to the dot. */
    cairo_translate (cr, at - size / 2, at - size / 2);
    cairo_scale (cr, size / 16, size / 16);
    for (guint i = 0; i < G_N_ELEMENTS (bolt); i++)
        cairo_line_to (cr, bolt[i][0], bolt[i][1]);
    cairo_close_path (cr);
    /* On green, white in the light style and near-black in the dark one. */
    if (color->red * 0.3 + color->green * 0.6 + color->blue * 0.1 > 0.6)
        cairo_set_source_rgba (cr, 0, 0, 0, 0.8);
    else
        cairo_set_source_rgb (cr, 1, 1, 1);
    cairo_fill (cr);
}

static void
cc_bluetooth_ring_snapshot (GtkWidget *widget, GtkSnapshot *snapshot)
{
    CcBluetoothRing *self = CC_BLUETOOTH_RING (widget);
    double width = gtk_widget_get_width (widget);
    double height = gtk_widget_get_height (widget);
    double radius = MIN (width, height) / 2 - THICKNESS / 2.0;
    GdkRGBA color;
    cairo_t *cr;

    gtk_widget_get_color (widget, &color);
    cr = gtk_snapshot_append_cairo (snapshot, &GRAPHENE_RECT_INIT (0, 0, width, height));
    cairo_translate (cr, width / 2, height / 2);
    cairo_set_line_width (cr, THICKNESS);
    cairo_set_source_rgba (cr, color.red, color.green, color.blue, color.alpha * 0.25);
    cairo_arc (cr, 0, 0, radius, 0, 2 * G_PI);
    cairo_stroke (cr);
    if (self->level > 0) {
        cairo_set_line_cap (cr, CAIRO_LINE_CAP_ROUND);
        gdk_cairo_set_source_rgba (cr, &color);
        cairo_arc (cr, 0, 0, radius, -G_PI_2, -G_PI_2 + 2 * G_PI * MIN (1.0, self->level / 100.0));
        cairo_stroke (cr);
    }
    if (self->charging)
        draw_bolt (cr, &color, radius);
    cairo_destroy (cr);

    GTK_WIDGET_CLASS (cc_bluetooth_ring_parent_class)->snapshot (widget, snapshot);
}

static void
cc_bluetooth_ring_dispose (GObject *object)
{
    CcBluetoothRing *self = CC_BLUETOOTH_RING (object);

    g_clear_pointer (&self->icon, gtk_widget_unparent);

    G_OBJECT_CLASS (cc_bluetooth_ring_parent_class)->dispose (object);
}

static void
cc_bluetooth_ring_class_init (CcBluetoothRingClass *klass)
{
    GtkWidgetClass *widget_class = GTK_WIDGET_CLASS (klass);

    G_OBJECT_CLASS (klass)->dispose = cc_bluetooth_ring_dispose;
    widget_class->snapshot = cc_bluetooth_ring_snapshot;

    gtk_widget_class_set_layout_manager_type (widget_class, GTK_TYPE_BIN_LAYOUT);
    gtk_widget_class_set_css_name (widget_class, "turtle-bt-ring");
}

static void
cc_bluetooth_ring_init (CcBluetoothRing *self)
{
    gtk_widget_set_size_request (GTK_WIDGET (self), RING_SIZE, RING_SIZE);
    gtk_widget_set_halign (GTK_WIDGET (self), GTK_ALIGN_CENTER);
    self->icon = gtk_image_new ();
    gtk_image_set_pixel_size (GTK_IMAGE (self->icon), ICON_SIZE);
    gtk_widget_set_halign (self->icon, GTK_ALIGN_CENTER);
    gtk_widget_set_valign (self->icon, GTK_ALIGN_CENTER);
    gtk_widget_set_parent (self->icon, GTK_WIDGET (self));
}

GtkWidget *
cc_bluetooth_ring_new (void)
{
    return g_object_new (CC_TYPE_BLUETOOTH_RING, NULL);
}

void
cc_bluetooth_ring_set (CcBluetoothRing *self, const char *icon_name, int level, gboolean charging)
{
    GtkWidget *widget = GTK_WIDGET (self);

    self->level = level;
    self->charging = charging;
    gtk_image_set_from_icon_name (GTK_IMAGE (self->icon), icon_name);
    gtk_widget_remove_css_class (widget, "low");
    gtk_widget_remove_css_class (widget, "charging");
    if (charging)
        gtk_widget_add_css_class (widget, "charging");
    else if (level <= CC_BLUETOOTH_LOW_LEVEL)
        gtk_widget_add_css_class (widget, "low");
    gtk_widget_queue_draw (widget);
}
