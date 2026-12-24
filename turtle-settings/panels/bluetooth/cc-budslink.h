/* cc-budslink.h
 *
 * turtle-shell: the client side of BudsLink (io.github.maniacx.BudsLink), a
 * separate app that knows each earbud's battery and the noise control of many
 * earbuds and headphones. The C twin of the shell's
 * js/ui/turtle/bluetooth/budsLink.js, which describes its D-Bus service.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#pragma once

#include <gio/gio.h>

G_BEGIN_DECLS

#define CC_BUDSLINK_APP_ID "io.github.maniacx.BudsLink"

typedef enum {
    CC_BT_BATTERY_LEFT,
    CC_BT_BATTERY_CASE,
    CC_BT_BATTERY_RIGHT,
    CC_BT_BATTERY_SINGLE,
} CcBtBatteryKind;

typedef struct {
    CcBtBatteryKind kind;
    char *icon;
    int level; /* 0..100 */
    gboolean charging;
} CcBtBattery;

CcBtBattery *cc_bt_battery_new (CcBtBatteryKind kind, const char *icon, int level, gboolean charging);
void cc_bt_battery_free (CcBtBattery *battery);

/* One button of a set, or one check or radio button. */
typedef struct {
    int index; /* from 1 */
    char *name;
    char *icon; /* may be NULL */
    gboolean active;
} CcBudsLinkChoice;

/* A set of buttons where one is on, e.g. "Noise Control". */
typedef struct {
    int id;
    char *title;
    int value; /* the index of the one that's on, 0 for none */
    GPtrArray *choices;
} CcBudsLinkToggle;

typedef enum {
    CC_BUDSLINK_BOX_SLIDER,
    CC_BUDSLINK_BOX_CHECKS,
    CC_BUDSLINK_BOX_RADIO,
} CcBudsLinkBoxType;

/* The extra box: a slider, check buttons or radio buttons. */
typedef struct {
    int id;
    CcBudsLinkBoxType type;
    char *title;
    int value;          /* the slider's 0..100, or the radio button's index */
    GPtrArray *choices; /* NULL for a slider */
} CcBudsLinkBox;

void cc_budslink_box_free (CcBudsLinkBox *box);

#define CC_TYPE_BUDSLINK (cc_budslink_get_type ())
G_DECLARE_FINAL_TYPE (CcBudsLink, cc_budslink, CC, BUDSLINK, GObject)

/* Emits "changed" when a device came, went or changed. */
CcBudsLink *cc_budslink_new (void);

gboolean cc_budslink_is_installed (void);

/* Whether the service should run (earbuds or headphones are connected). */
void cc_budslink_set_wanted (CcBudsLink *self, gboolean wanted);

/* For the device at a BlueZ object path: */
gboolean cc_budslink_has_device (CcBudsLink *self, const char *path);
char *cc_budslink_get_icon (CcBudsLink *self, const char *path);
GPtrArray *cc_budslink_get_batteries (CcBudsLink *self, const char *path); /* of CcBtBattery */
GPtrArray *cc_budslink_get_toggles (CcBudsLink *self, const char *path);   /* of CcBudsLinkToggle */
CcBudsLinkBox *cc_budslink_get_box (CcBudsLink *self, const char *path);

void cc_budslink_set_toggle (CcBudsLink *self, const char *path, int id, int index);
void cc_budslink_set_slider (CcBudsLink *self, const char *path, int id, int value);
void cc_budslink_set_slider_dragging (CcBudsLink *self, const char *path, int id, gboolean dragging);
void cc_budslink_set_check (CcBudsLink *self, const char *path, int id, int index, gboolean active);
void cc_budslink_set_radio (CcBudsLink *self, const char *path, int id, int index);

/* Opens the device's own settings in BudsLink. */
void cc_budslink_open_settings (CcBudsLink *self, const char *path);

G_END_DECLS
