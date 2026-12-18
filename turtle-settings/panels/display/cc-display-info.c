/* cc-display-info.c
 *
 * Reads the few parts of a display's EDID the Displays page shows: its
 * physical size, its color primaries (to tell a real wide-color display from
 * one that only reports sRGB-like primaries, and to say how much of each
 * color range it covers) and its HDR static metadata (peak brightness).
 * The EDID comes from /sys/class/drm, which any user can read; nothing is
 * sent to the display.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-display-info.h"

#include <glib/gi18n.h>
#include <math.h>
#include <string.h>

#define EDID_BLOCK 128
#define INFO_KEY "cc-display-info"
/* P3 coverage above which Wide Color is worth offering. Displays that only
 * report sRGB-like primaries cover about 74 %. */
#define WIDE_GAMUT_P3_COVERAGE 0.85

static const double GAMUTS[][3][2] = {
    [CC_DISPLAY_GAMUT_SRGB] = { { 0.640, 0.330 }, { 0.300, 0.600 }, { 0.150, 0.060 } },
    [CC_DISPLAY_GAMUT_DCI_P3] = { { 0.680, 0.320 }, { 0.265, 0.690 }, { 0.150, 0.060 } },
    [CC_DISPLAY_GAMUT_BT2020] = { { 0.708, 0.292 }, { 0.170, 0.797 }, { 0.131, 0.046 } },
};

void
cc_display_info_free (CcDisplayInfo *info)
{
    g_free (info);
}

static double
chromaticity (const guint8 *edid, int high_byte, int low_byte, int low_shift)
{
    int value = (edid[high_byte] << 2) | ((edid[low_byte] >> low_shift) & 0x3);

    return value / 1024.0;
}

static double
cta_luminance (guint8 code)
{
    return 50.0 * pow (2.0, code / 32.0);
}

static void
parse_cta_block (CcDisplayInfo *info, const guint8 *block)
{
    guint8 dtd_offset = block[2];
    guint i;

    if (dtd_offset < 4 || dtd_offset > EDID_BLOCK)
        dtd_offset = EDID_BLOCK - 1;

    for (i = 4; i < dtd_offset;) {
        guint8 tag = block[i] >> 5;
        guint8 length = block[i] & 0x1f;
        const guint8 *data = block + i;

        if (i + length >= dtd_offset)
            break;

        /* Extended tag 6: HDR static metadata. */
        if (tag == 7 && length >= 3 && data[1] == 6) {
            info->supports_pq = (data[2] & (1 << 2)) != 0;
            if (length >= 4 && data[4] != 0)
                info->max_luminance = cta_luminance (data[4]);
            if (length >= 5 && data[5] != 0)
                info->max_fall = cta_luminance (data[5]);
            if (length >= 6 && info->max_luminance > 0)
                info->min_luminance = info->max_luminance * pow (data[6] / 255.0, 2) / 100.0;
        }

        i += length + 1;
    }
}

CcDisplayInfo *
cc_display_info_new_from_edid (const guint8 *edid, gsize length)
{
    static const guint8 header[] = { 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00 };
    g_autoptr(CcDisplayInfo) info = NULL;
    guint n_extensions, i;

    if (length < EDID_BLOCK || memcmp (edid, header, sizeof (header)) != 0)
        return NULL;

    info = g_new0 (CcDisplayInfo, 1);

    info->width_cm = edid[21];
    info->height_cm = edid[22];

    info->primaries[0][0] = chromaticity (edid, 27, 25, 6);
    info->primaries[0][1] = chromaticity (edid, 28, 25, 4);
    info->primaries[1][0] = chromaticity (edid, 29, 25, 2);
    info->primaries[1][1] = chromaticity (edid, 30, 25, 0);
    info->primaries[2][0] = chromaticity (edid, 31, 26, 6);
    info->primaries[2][1] = chromaticity (edid, 32, 26, 4);
    info->white[0] = chromaticity (edid, 33, 26, 2);
    info->white[1] = chromaticity (edid, 34, 26, 0);
    info->has_primaries = info->primaries[0][0] > 0 && info->primaries[1][1] > 0 && info->primaries[2][0] > 0;

    n_extensions = edid[126];
    for (i = 1; i <= n_extensions && (i + 1) * EDID_BLOCK <= length; i++) {
        const guint8 *block = edid + i * EDID_BLOCK;

        if (block[0] == 0x02)
            parse_cta_block (info, block);
    }

    return g_steal_pointer (&info);
}

static GBytes *
read_edid (const char *connector)
{
    const char *override = g_getenv ("TURTLE_DISPLAY_EDID");
    g_autoptr(GDir) dir = NULL;
    g_autofree char *suffix = NULL;
    const char *name;

    if (override != NULL && override[0] != '\0') {
        char *contents;
        gsize length;

        if (!g_file_get_contents (override, &contents, &length, NULL))
            return NULL;
        return g_bytes_new_take (contents, length);
    }

    if (connector == NULL)
        return NULL;

    dir = g_dir_open ("/sys/class/drm", 0, NULL);
    if (dir == NULL)
        return NULL;

    /* Entries are named like card1-DP-1. */
    suffix = g_strconcat ("-", connector, NULL);
    while ((name = g_dir_read_name (dir)) != NULL) {
        g_autofree char *path = NULL;
        char *contents;
        gsize length;

        if (!g_str_has_prefix (name, "card") || !g_str_has_suffix (name, suffix))
            continue;
        if (strlen (name) != strlen ("card") + strspn (name + 4, "0123456789") + strlen (suffix))
            continue;

        path = g_build_filename ("/sys/class/drm", name, "edid", NULL);
        if (g_file_get_contents (path, &contents, &length, NULL)) {
            if (length >= EDID_BLOCK)
                return g_bytes_new_take (contents, length);
            g_free (contents);
        }
    }

    return NULL;
}

const CcDisplayInfo *
cc_display_info_get (CcDisplayMonitor *monitor)
{
    CcDisplayInfo *info;
    g_autoptr(GBytes) edid = NULL;

    g_return_val_if_fail (CC_IS_DISPLAY_MONITOR (monitor), NULL);

    /* A monitor whose EDID can't be read is marked with a non-NULL dummy
     * so it isn't read again. */
    info = g_object_get_data (G_OBJECT (monitor), INFO_KEY);
    if (info != NULL)
        return info->has_primaries || info->width_cm > 0 || info->max_luminance > 0 || info->supports_pq ? info : NULL;

    edid = read_edid (cc_display_monitor_get_connector_name (monitor));
    if (edid != NULL)
        info = cc_display_info_new_from_edid (g_bytes_get_data (edid, NULL), g_bytes_get_size (edid));
    if (info == NULL)
        info = g_new0 (CcDisplayInfo, 1);

    g_object_set_data_full (G_OBJECT (monitor), INFO_KEY, info, (GDestroyNotify) cc_display_info_free);

    return cc_display_info_get (monitor);
}

typedef struct {
    double x, y;
} Point;

static double
polygon_area (const Point *points, guint n)
{
    double area = 0;
    guint i;

    for (i = 0; i < n; i++) {
        const Point *a = &points[i], *b = &points[(i + 1) % n];

        area += a->x * b->y - b->x * a->y;
    }

    return area / 2;
}

static gboolean
inside (Point p, Point a, Point b)
{
    return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) >= 0;
}

static Point
intersection (Point p, Point q, Point a, Point b)
{
    double a1 = q.y - p.y, b1 = p.x - q.x, c1 = a1 * p.x + b1 * p.y;
    double a2 = b.y - a.y, b2 = a.x - b.x, c2 = a2 * a.x + b2 * a.y;
    double det = a1 * b2 - a2 * b1;

    if (fabs (det) < 1e-12)
        return p;

    return (Point){ (b2 * c1 - b1 * c2) / det, (a1 * c2 - a2 * c1) / det };
}

/* Area of the intersection of two triangles (Sutherland-Hodgman). */
static double
triangle_overlap (const double subject[3][2], const double clip[3][2])
{
    Point clip_points[3], output[12], input[12];
    guint n_output = 3, i, j;

    for (i = 0; i < 3; i++) {
        output[i] = (Point){ subject[i][0], subject[i][1] };
        clip_points[i] = (Point){ clip[i][0], clip[i][1] };
    }

    /* Counter-clockwise, so "inside" is to the left of each edge. */
    if (polygon_area (clip_points, 3) < 0) {
        Point tmp = clip_points[1];
        clip_points[1] = clip_points[2];
        clip_points[2] = tmp;
    }

    for (i = 0; i < 3 && n_output > 0; i++) {
        Point a = clip_points[i], b = clip_points[(i + 1) % 3];
        guint n_input = n_output;

        memcpy (input, output, sizeof (Point) * n_input);
        n_output = 0;

        for (j = 0; j < n_input && n_output < G_N_ELEMENTS (output) - 1; j++) {
            Point current = input[j], previous = input[(j + n_input - 1) % n_input];

            if (inside (current, a, b)) {
                if (!inside (previous, a, b))
                    output[n_output++] = intersection (previous, current, a, b);
                output[n_output++] = current;
            } else if (inside (previous, a, b)) {
                output[n_output++] = intersection (previous, current, a, b);
            }
        }
    }

    return n_output >= 3 ? fabs (polygon_area (output, n_output)) : 0;
}

double
cc_display_info_get_coverage (const CcDisplayInfo *info, CcDisplayGamut gamut)
{
    Point target[3];
    guint i;

    g_return_val_if_fail (info != NULL, 0);
    g_return_val_if_fail (gamut < G_N_ELEMENTS (GAMUTS), 0);

    if (!info->has_primaries)
        return 0;

    for (i = 0; i < 3; i++)
        target[i] = (Point){ GAMUTS[gamut][i][0], GAMUTS[gamut][i][1] };

    return MIN (1.0, triangle_overlap (info->primaries, GAMUTS[gamut]) / fabs (polygon_area (target, 3)));
}

gboolean
cc_display_monitor_offers_wide_color (CcDisplayMonitor *monitor)
{
    const CcDisplayInfo *info;

    if (!cc_display_monitor_supports_color_mode (monitor, CC_DISPLAY_COLOR_MODE_SDR_NATIVE))
        return FALSE;

    /* Never hide the mode the display is in. */
    if (cc_display_monitor_get_color_mode (monitor) == CC_DISPLAY_COLOR_MODE_SDR_NATIVE)
        return TRUE;

    info = cc_display_info_get (monitor);
    return info != NULL && cc_display_info_get_coverage (info, CC_DISPLAY_GAMUT_DCI_P3) >= WIDE_GAMUT_P3_COVERAGE;
}

char *
cc_display_dup_resolution_name (int width, int height)
{
    int w = MAX (width, height), h = MIN (width, height);

    if ((w == 3840 || w == 4096) && h == 2160)
        return g_strdup (_("4K"));
    if (w == 5120 && h == 2880)
        return g_strdup (_("5K"));
    if (w == 7680 && h == 4320)
        return g_strdup (_("8K"));
    if (w == 2560 && h == 1440)
        return g_strdup (_("1440p"));
    if (w == 1920 && h == 1080)
        return g_strdup (_("1080p"));

    return g_strdup_printf ("%d × %d", width, height);
}

const char *
cc_display_connector_type_name (const char *connector)
{
    static const struct {
        const char *prefix;
        const char *name;
    } types[] = {
        { "eDP", N_("Built-in") },
        { "LVDS", N_("Built-in") },
        { "DSI", N_("Built-in") },
        { "DP", N_("DisplayPort") },
        { "HDMI", N_("HDMI") },
        { "DVI", N_("DVI") },
        { "VGA", N_("VGA") },
        { "Virtual", N_("Virtual") },
        { "Meta", N_("Virtual") },
    };
    guint i;

    if (connector == NULL)
        return NULL;

    for (i = 0; i < G_N_ELEMENTS (types); i++) {
        if (g_str_has_prefix (connector, types[i].prefix))
            return _(types[i].name);
    }

    return connector;
}

char *
cc_display_monitor_dup_summary (CcDisplayMonitor *monitor, gboolean show_primary)
{
    g_autoptr(GPtrArray) parts = g_ptr_array_new_with_free_func (g_free);
    CcDisplayMode *mode;

    if (!cc_display_monitor_is_active (monitor))
        return g_strdup (_("Off"));

    if (show_primary && cc_display_monitor_is_primary (monitor))
        g_ptr_array_add (parts, g_strdup (_("Main display")));

    mode = cc_display_monitor_get_mode (monitor);
    if (mode == NULL)
        mode = cc_display_monitor_get_preferred_mode (monitor);
    if (mode != NULL) {
        int width, height;

        cc_display_mode_get_resolution (mode, &width, &height);
        g_ptr_array_add (parts, cc_display_dup_resolution_name (width, height));
    }

    if (cc_display_monitor_supports_color_mode (monitor, CC_DISPLAY_COLOR_MODE_BT2100))
        g_ptr_array_add (parts, g_strdup (_("HDR")));
    if (cc_display_monitor_offers_wide_color (monitor))
        g_ptr_array_add (parts, g_strdup (_("Wide color")));
    if (cc_display_monitor_supports_variable_refresh_rate (monitor))
        g_ptr_array_add (parts, g_strdup (_("Smooth motion")));

    g_ptr_array_add (parts, NULL);

    /* Translators: separates the parts of a display's summary ("4K · HDR") */
    return g_strjoinv (_(" · "), (char **) parts->pdata);
}
