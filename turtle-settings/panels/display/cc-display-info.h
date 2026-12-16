/* cc-display-info.h
 *
 * What a display says about itself (its EDID), in terms the Displays page
 * can show: its color range, HDR brightness and size.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include <glib.h>

#include "cc-display-config.h"

G_BEGIN_DECLS

typedef enum {
    CC_DISPLAY_GAMUT_SRGB,
    CC_DISPLAY_GAMUT_DCI_P3,
    CC_DISPLAY_GAMUT_BT2020,
} CcDisplayGamut;

typedef struct {
    int width_cm;
    int height_cm;

    gboolean has_primaries;
    double primaries[3][2]; /* red, green, blue: CIE 1931 x, y */
    double white[2];

    /* From the HDR static metadata; 0 when the display doesn't say. */
    gboolean supports_pq;
    double max_luminance;
    double max_fall;
    double min_luminance;
} CcDisplayInfo;

CcDisplayInfo *cc_display_info_new_from_edid (const guint8 *edid, gsize length);
void cc_display_info_free (CcDisplayInfo *info);
G_DEFINE_AUTOPTR_CLEANUP_FUNC (CcDisplayInfo, cc_display_info_free)

/* The monitor's info, read once from /sys/class/drm and kept on the monitor.
 * NULL when its EDID can't be read. $TURTLE_DISPLAY_EDID (a file) replaces
 * every monitor's EDID, for tests. */
const CcDisplayInfo *cc_display_info_get (CcDisplayMonitor *monitor);

/* Share (0..1) of a color range the display covers, in CIE 1931 xy. */
double cc_display_info_get_coverage (const CcDisplayInfo *info, CcDisplayGamut gamut);

/* Whether Wide Color is worth offering: Mutter offers its native color mode
 * for any display that reports its primaries, even plain sRGB ones. */
gboolean cc_display_monitor_offers_wide_color (CcDisplayMonitor *monitor);

/* "4K · HDR · Smooth motion", for the monitor's row on the Displays page. */
char *cc_display_monitor_dup_summary (CcDisplayMonitor *monitor, gboolean show_primary);

/* "4K", "1440p" or "2560 × 1080". */
char *cc_display_dup_resolution_name (int width, int height);

/* "DisplayPort", "HDMI"…, from a connector name such as "DP-1". */
const char *cc_display_connector_type_name (const char *connector);

G_END_DECLS
