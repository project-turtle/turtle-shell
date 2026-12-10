/*
 * turtle-settings: touchpad scroll and gesture speed calibration.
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

#pragma once

#include <adwaita.h>

G_BEGIN_DECLS

/* Both speeds are clamped like the shell does (and mutter!4952). */
#define CC_TOUCHPAD_SPEED_MIN 0.05
#define CC_TOUCHPAD_SPEED_MAX 10.0

#define CC_TYPE_TOUCHPAD_CALIBRATION (cc_touchpad_calibration_get_type ())
G_DECLARE_FINAL_TYPE (CcTouchpadCalibration, cc_touchpad_calibration, CC, TOUCHPAD_CALIBRATION, AdwDialog)

CcTouchpadCalibration *cc_touchpad_calibration_new (void);

void cc_touchpad_calibration_speeds_for_swipe (double  swipe_units,
                                               double *scroll_speed,
                                               double *gesture_speed);

G_END_DECLS
