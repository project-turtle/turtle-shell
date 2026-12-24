/* cc-bluetooth-pin.c
 *
 * turtle-shell: see cc-bluetooth-pin.h. After gnome-bluetooth's lib/pin.c,
 * Copyright (C) 2009 Bastien Nocera <hadess@hadess.net>.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-bluetooth-pin.h"

#include <string.h>

/* In the gnome-bluetooth package. */
#define PIN_DATABASE "gnome-bluetooth-3.0/pin-code-database.xml"
#define MAX_DIGITS_PREFIX "max:"

static const struct {
    const char *name;
    guint type;
} type_names[] = {
    { "mouse", BLUETOOTH_TYPE_MOUSE },
    { "tablet", BLUETOOTH_TYPE_TABLET },
    { "keyboard", BLUETOOTH_TYPE_KEYBOARD },
    { "headset", BLUETOOTH_TYPE_HEADSET },
    { "headphones", BLUETOOTH_TYPE_HEADPHONES },
    { "audio", BLUETOOTH_TYPE_OTHER_AUDIO },
    { "printer", BLUETOOTH_TYPE_PRINTER },
    { "network", BLUETOOTH_TYPE_NETWORK },
    { "joypad", BLUETOOTH_TYPE_JOYPAD },
};

typedef struct {
    guint type;
    const char *address;
    const char *name;

    char *pin;
    guint max_digits;
    gboolean confirm;
} PinSearch;

static guint
type_from_name (const char *name)
{
    for (guint i = 0; i < G_N_ELEMENTS (type_names); i++) {
        if (g_str_equal (type_names[i].name, name))
            return type_names[i].type;
    }
    return BLUETOOTH_TYPE_ANY;
}

/* The first matching device wins: specific ones come first in the file. */
static void
on_start_element (GMarkupParseContext *context,
                  const char          *element,
                  const char         **names,
                  const char         **values,
                  gpointer             data,
                  GError             **error)
{
    PinSearch *search = data;
    gboolean confirm = TRUE;

    if (search->pin != NULL || search->max_digits != 0 || !g_str_equal (element, "device"))
        return;

    for (; *names != NULL; names++, values++) {
        if (g_str_equal (*names, "type")) {
            guint type = type_from_name (*values);

            if (type != BLUETOOTH_TYPE_ANY && type != search->type)
                return;
        } else if (g_str_equal (*names, "oui")) {
            if (!g_str_has_prefix (search->address, *values))
                return;
        } else if (g_str_equal (*names, "vendor")) {
            /* Would need the hardware database for one remote control. */
            return;
        } else if (g_str_equal (*names, "name")) {
            if (search->name == NULL || strstr (search->name, *values) == NULL)
                return;
            confirm = FALSE;
        } else if (g_str_equal (*names, "pin")) {
            if (g_str_has_prefix (*values, MAX_DIGITS_PREFIX))
                search->max_digits = MIN (g_ascii_strtoull (*values + strlen (MAX_DIGITS_PREFIX), NULL, 10),
                                          CC_BLUETOOTH_PIN_DIGITS);
            else
                search->pin = g_strdup (*values);
            search->confirm = confirm;
            return;
        }
    }
}

static char *
load_database (gsize *length)
{
    for (const char *const *dir = g_get_system_data_dirs (); *dir != NULL; dir++) {
        g_autofree char *path = g_build_filename (*dir, PIN_DATABASE, NULL);
        char *contents;

        if (g_file_get_contents (path, &contents, length, NULL))
            return contents;
    }
    g_debug ("No PIN database (" PIN_DATABASE ")");
    return NULL;
}

char *
cc_bluetooth_pin_lookup (guint type, const char *address, const char *name, guint *max_digits, gboolean *confirm)
{
    static const GMarkupParser parser = { .start_element = on_start_element };
    PinSearch search = { .type = type, .address = address != NULL ? address : "", .name = name, .confirm = TRUE };
    g_autoptr(GMarkupParseContext) context = NULL;
    g_autoptr(GError) error = NULL;
    g_autofree char *contents = NULL;
    gsize length = 0;

    contents = load_database (&length);
    if (contents != NULL) {
        context = g_markup_parse_context_new (&parser, 0, &search, NULL);
        if (!g_markup_parse_context_parse (context, contents, length, &error))
            g_warning ("Failed to read the PIN database: %s", error->message);
    }

    if (max_digits != NULL)
        *max_digits = search.max_digits;
    if (confirm != NULL)
        *confirm = search.confirm;
    return search.pin;
}

char *
cc_bluetooth_pin_random (guint n_digits)
{
    GString *pin = g_string_new (NULL);

    if (n_digits == 0)
        n_digits = CC_BLUETOOTH_PIN_DIGITS;
    /* No leading zero: some keyboards swallow it. */
    g_string_append_printf (pin, "%d", g_random_int_range (1, 10));
    for (guint i = 1; i < n_digits; i++)
        g_string_append_printf (pin, "%d", g_random_int_range (0, 10));
    return g_string_free (pin, FALSE);
}

char *
cc_bluetooth_pin_icade (char **display)
{
    static const char *const arrows[] = { "⬆", "⬇", "⬅", "➡" };
    GString *pin = g_string_new (NULL);
    GString *shown = g_string_new (NULL);

    for (guint i = 0; i < CC_BLUETOOTH_PIN_DIGITS; i++) {
        int direction = g_random_int_range (0, G_N_ELEMENTS (arrows));

        g_string_append_printf (pin, "%d", direction + 1);
        g_string_append (shown, arrows[direction]);
    }
    /* Then any of the white buttons. */
    g_string_append (shown, "❍");
    *display = g_string_free (shown, FALSE);
    return g_string_free (pin, FALSE);
}
