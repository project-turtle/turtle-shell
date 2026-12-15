/* cc-turtle-windows-panel.c
 *
 * Window Management panel (id "windows"), in the Mouse & Touchpad picture
 * style: Clicking Background Windows (Click Through / Bring Forward / When
 * Covered, Dim Background Windows and its development subpage), Dragging
 * Files (Drag Without Bringing Forward, Bring Forward While Dragging), Edge Tiling
 * and Reopen Windows, the App Switcher (merged from Multitasking) and Quick
 * Workspace Scroll, and Picture-in-Picture. Turtle Shell has no hot corner.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-windows-panel.h"
#include "cc-turtle-choice-row.h"
#include "cc-turtle-pip-page.h"
#include "cc-turtle-resources.h"

#include "cc-illustrated-row.h"

#include <glib/gi18n.h>
#include <math.h>

#define TURTLE_SCHEMA "org.gnome.shell.turtle"
#define PIP_SCHEMA "org.gnome.shell.turtle.pip"
#define ASSETS "/org/gnome/control-center/turtle/assets/"

/* background-click, in the order of the pictures. */
static const char *const BACKGROUND_CLICK_MODES[] = {
    "click-through",
    "bring-forward",
    "when-covered",
};

struct _CcTurtleWindowsPanel {
    CcPanel parent_instance;

    GSettings *settings;
    GSettings *pip_settings;
    GSettings *mutter_settings;
    GSettings *app_switcher_settings;
    GSettings *wm_keybindings_settings;
    GSettings *session_settings;
    gboolean updating;

    AdwPreferencesPage *page;

    AdwPreferencesGroup *background_group;
    CcTurtleChoiceRow *background_click_row;
    CcIllustratedRow *dim_row;
    GtkSwitch *dim_switch;
    AdwActionRow *dim_advanced_row;

    AdwPreferencesGroup *dragging_group;
    AdwSwitchRow *drag_without_forward_row;
    AdwSwitchRow *bring_forward_dragging_row;

    GtkSwitch *edge_tiling_switch;
    AdwSwitchRow *save_restore_row;

    AdwPreferencesGroup *app_switcher_group;
    CcTurtleChoiceRow *app_switcher_row;
    AdwSwitchRow *quick_workspace_scroll_row;
    AdwSwitchRow *wallpaper_slide_row;
    AdwActionRow *seam_advanced_row;

    AdwPreferencesGroup *pip_group;
    GtkSwitch *pip_enabled_switch;
    AdwSwitchRow *pip_tag_along_row;
};

CC_PANEL_REGISTER (CcTurtleWindowsPanel, cc_turtle_windows_panel)

static gboolean
has_key (GSettings *settings, const char *key)
{
    g_autoptr(GSettingsSchema) schema = NULL;

    if (settings == NULL)
        return FALSE;
    g_object_get (settings, "settings-schema", &schema, NULL);
    return schema != NULL && g_settings_schema_has_key (schema, key);
}

/* ---- Clicking Background Windows ---------------------------------------- */

static void
sync_background_click (CcTurtleWindowsPanel *self)
{
    g_autofree char *mode = g_settings_get_string (self->settings, "background-click");
    guint selected = 0;

    for (guint i = 0; i < G_N_ELEMENTS (BACKGROUND_CLICK_MODES); i++) {
        if (g_strcmp0 (mode, BACKGROUND_CLICK_MODES[i]) == 0)
            selected = i;
    }

    self->updating = TRUE;
    cc_turtle_choice_row_set_selected (self->background_click_row, selected);
    self->updating = FALSE;

    /* Dimming only matters while clicks are held back. */
    gtk_widget_set_sensitive (GTK_WIDGET (self->dim_row), selected != 0);
    gtk_widget_set_sensitive (GTK_WIDGET (self->dim_advanced_row), selected != 0);
}

static void
on_background_click_changed (CcTurtleWindowsPanel *self)
{
    guint selected;

    if (self->updating || self->settings == NULL)
        return;

    selected = cc_turtle_choice_row_get_selected (self->background_click_row);
    if (selected < G_N_ELEMENTS (BACKGROUND_CLICK_MODES))
        g_settings_set_string (self->settings, "background-click", BACKGROUND_CLICK_MODES[selected]);
}

static void
setup_background_windows (CcTurtleWindowsPanel *self)
{
    if (!has_key (self->settings, "background-click") ||
        !has_key (self->settings, "dim-background-windows"))
        return;
    gtk_widget_set_visible (GTK_WIDGET (self->dim_advanced_row),
                            has_key (self->settings, "dim-darkness"));

    cc_turtle_choice_row_add_option (self->background_click_row, _("Click _Through"),
                                     _("Clicks go straight into any window"),
                                     ASSETS "click-through@2x.webm");
    cc_turtle_choice_row_add_option (self->background_click_row, _("_Bring Forward"),
                                     _("The first click only brings a window to the front"),
                                     ASSETS "bring-forward@2x.webm");
    cc_turtle_choice_row_add_option (self->background_click_row, _("When C_overed"),
                                     _("Only windows behind others need an extra click"),
                                     ASSETS "when-covered@2x.webm");

    g_signal_connect_object (self->settings, "changed::background-click",
                             G_CALLBACK (sync_background_click), self, G_CONNECT_SWAPPED);
    sync_background_click (self);

    g_settings_bind (self->settings, "dim-background-windows",
                     self->dim_switch, "active", G_SETTINGS_BIND_DEFAULT);

    gtk_widget_set_visible (GTK_WIDGET (self->background_group), TRUE);
}

/* ---- Dragging Files ----------------------------------------------------- */

static void
setup_dragging (CcTurtleWindowsPanel *self)
{
    if (!has_key (self->settings, "drag-without-bringing-forward") ||
        !has_key (self->settings, "bring-forward-while-dragging"))
        return;

    g_settings_bind (self->settings, "drag-without-bringing-forward",
                     self->drag_without_forward_row, "active", G_SETTINGS_BIND_DEFAULT);
    g_settings_bind (self->settings, "bring-forward-while-dragging",
                     self->bring_forward_dragging_row, "active", G_SETTINGS_BIND_DEFAULT);
    gtk_widget_set_visible (GTK_WIDGET (self->dragging_group), TRUE);
}

/* dim-tint-color: Wallpaper Color, Accent Color or Custom (a CSS color,
 * picked with the color button beside the list). */
enum {
    TINT_WALLPAPER,
    TINT_ACCENT,
    TINT_CUSTOM,
};

typedef struct {
    GSettings *settings;
    AdwComboRow *combo;
    GtkColorDialogButton *button;
    gboolean syncing;
} TintColorRow;

static void
tint_color_row_free (gpointer data)
{
    TintColorRow *t = data;

    g_signal_handlers_disconnect_by_data (t->settings, t);
    g_object_unref (t->settings);
    g_free (t);
}

static void
sync_tint_color (TintColorRow *t)
{
    g_autofree char *value = g_settings_get_string (t->settings, "dim-tint-color");
    guint selected = TINT_CUSTOM;
    GdkRGBA rgba;

    if (g_strcmp0 (value, "wallpaper") == 0)
        selected = TINT_WALLPAPER;
    else if (g_strcmp0 (value, "accent") == 0)
        selected = TINT_ACCENT;

    t->syncing = TRUE;
    adw_combo_row_set_selected (t->combo, selected);
    if (selected == TINT_CUSTOM && gdk_rgba_parse (&rgba, value))
        gtk_color_dialog_button_set_rgba (t->button, &rgba);
    gtk_widget_set_visible (GTK_WIDGET (t->button), selected == TINT_CUSTOM);
    t->syncing = FALSE;
}

static void
write_custom_tint_color (TintColorRow *t)
{
    const GdkRGBA *rgba = gtk_color_dialog_button_get_rgba (t->button);
    g_autofree char *hex = g_strdup_printf ("#%02x%02x%02x",
                                            (int) round (CLAMP (rgba->red, 0, 1) * 255),
                                            (int) round (CLAMP (rgba->green, 0, 1) * 255),
                                            (int) round (CLAMP (rgba->blue, 0, 1) * 255));

    g_settings_set_string (t->settings, "dim-tint-color", hex);
}

static void
on_tint_color_selected (TintColorRow *t)
{
    if (t->syncing)
        return;

    switch (adw_combo_row_get_selected (t->combo)) {
    case TINT_WALLPAPER:
        g_settings_set_string (t->settings, "dim-tint-color", "wallpaper");
        break;
    case TINT_ACCENT:
        g_settings_set_string (t->settings, "dim-tint-color", "accent");
        break;
    default:
        write_custom_tint_color (t);
    }
}

static void
on_tint_custom_color (TintColorRow *t)
{
    if (!t->syncing && adw_combo_row_get_selected (t->combo) == TINT_CUSTOM)
        write_custom_tint_color (t);
}

static void
add_tint_color_row (AdwPreferencesGroup *group)
{
    const char *const choices[] = { _("Wallpaper Color"), _("Accent Color"), _("Custom"), NULL };
    TintColorRow *t = g_new0 (TintColorRow, 1);
    GdkRGBA blue;

    t->settings = g_settings_new (TURTLE_SCHEMA);
    t->combo = ADW_COMBO_ROW (adw_combo_row_new ());
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (t->combo), _("Tint Color"));
    adw_combo_row_set_model (t->combo, G_LIST_MODEL (gtk_string_list_new (choices)));

    t->button = GTK_COLOR_DIALOG_BUTTON (gtk_color_dialog_button_new (gtk_color_dialog_new ()));
    gtk_color_dialog_set_with_alpha (gtk_color_dialog_button_get_dialog (t->button), FALSE);
    gtk_widget_set_valign (GTK_WIDGET (t->button), GTK_ALIGN_CENTER);
    gtk_widget_set_tooltip_text (GTK_WIDGET (t->button), _("Custom Tint Color"));
    gdk_rgba_parse (&blue, "#3584e4");
    gtk_color_dialog_button_set_rgba (t->button, &blue);
    adw_action_row_add_suffix (ADW_ACTION_ROW (t->combo), GTK_WIDGET (t->button));

    g_object_set_data_full (G_OBJECT (t->combo), "tint-color-row", t, tint_color_row_free);
    sync_tint_color (t);
    g_signal_connect_swapped (t->combo, "notify::selected", G_CALLBACK (on_tint_color_selected), t);
    g_signal_connect_swapped (t->button, "notify::rgba", G_CALLBACK (on_tint_custom_color), t);
    g_signal_connect_swapped (t->settings, "changed::dim-tint-color", G_CALLBACK (sync_tint_color), t);

    adw_preferences_group_add (group, GTK_WIDGET (t->combo));
}

static AdwPreferencesGroup *
add_dim_group (AdwPreferencesPage *page, const char *title, const char *description)
{
    AdwPreferencesGroup *group = ADW_PREFERENCES_GROUP (adw_preferences_group_new ());

    adw_preferences_group_set_title (group, title);
    if (description != NULL)
        adw_preferences_group_set_description (group, description);
    adw_preferences_page_add (page, group);
    return group;
}

static void
on_dim_advanced_activated (CcTurtleWindowsPanel *self)
{
    AdwToolbarView *toolbar = ADW_TOOLBAR_VIEW (adw_toolbar_view_new ());
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE (adw_preferences_page_new ());
    AdwPreferencesGroup *group;

    adw_toolbar_view_add_top_bar (toolbar, adw_header_bar_new ());
    adw_toolbar_view_set_content (toolbar, GTK_WIDGET (page));
    adw_preferences_page_set_description (page,
        _("Development settings for how background windows look while dimmed. "
          "For trying out what feels right; these may change or go away."));

    group = add_dim_group (page, _("Shade"), NULL);
    cc_turtle_add_percent_scale (self->settings, group, "dim-darkness", _("Darkness"),
                                 _("How much darker they get"), 0.0, 0.8, 0.01);

    if (has_key (self->settings, "dim-tint") && has_key (self->settings, "dim-tint-color")) {
        group = add_dim_group (page, _("Tint"), NULL);
        cc_turtle_add_percent_scale (self->settings, group, "dim-tint", _("Strength"),
                                     _("How much of the tint color they take on"), 0.0, 1.0, 0.01);
        add_tint_color_row (group);
    }

    if (has_key (self->settings, "dim-blur")) {
        GtkWidget *row = adw_switch_row_new ();

        group = add_dim_group (page, _("Blur"), NULL);
        adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), _("Blur Windows"));
        adw_action_row_set_subtitle (ADW_ACTION_ROW (row), _("A slight 4 px blur"));
        g_settings_bind (self->settings, "dim-blur", row, "active", G_SETTINGS_BIND_DEFAULT);
        adw_preferences_group_add (group, row);
    }

    cc_panel_push_subpage (CC_PANEL (self),
                           adw_navigation_page_new (GTK_WIDGET (toolbar), _("Dim Background Windows")));
}

/* ---- Seam Look (development settings) ----------------------------------- */

/* The seam's easing choices: key values and labels, in the same order. */
static const char * const seam_easings[] = {
    "linear", "ease-in-quad", "ease-out-quad", "ease-in-out-quad",
    "ease-in-cubic", "ease-out-cubic", "ease-in-out-cubic", "ease-in-out-sine", NULL
};

static gboolean
easing_get_mapping (GValue *value, GVariant *variant, gpointer data)
{
    const char *easing = g_variant_get_string (variant, NULL);

    for (guint i = 0; seam_easings[i] != NULL; i++) {
        if (g_str_equal (seam_easings[i], easing)) {
            g_value_set_uint (value, i);
            return TRUE;
        }
    }
    g_value_set_uint (value, 0);
    return TRUE;
}

static GVariant *
easing_set_mapping (const GValue *value, const GVariantType *type, gpointer data)
{
    guint i = g_value_get_uint (value);

    if (i >= G_N_ELEMENTS (seam_easings) - 1)
        i = 0;
    return g_variant_new_string (seam_easings[i]);
}

static void
add_seam_switch (GSettings *settings, AdwPreferencesGroup *group, const char *key,
                 const char *title, const char *subtitle)
{
    GtkWidget *row = adw_switch_row_new ();

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    if (subtitle != NULL)
        adw_action_row_set_subtitle (ADW_ACTION_ROW (row), subtitle);
    g_settings_bind (settings, key, row, "active", G_SETTINGS_BIND_DEFAULT);
    adw_preferences_group_add (group, row);
}

/* A number: px (integer key) or a multiplier (double key). */
static void
add_seam_spin (GSettings *settings, AdwPreferencesGroup *group, const char *key,
               const char *title, const char *subtitle,
               double lower, double upper, double step, guint digits)
{
    GtkWidget *row = adw_spin_row_new_with_range (lower, upper, step);

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    if (subtitle != NULL)
        adw_action_row_set_subtitle (ADW_ACTION_ROW (row), subtitle);
    adw_spin_row_set_digits (ADW_SPIN_ROW (row), digits);
    g_settings_bind (settings, key, row, "value", G_SETTINGS_BIND_DEFAULT);
    adw_preferences_group_add (group, row);
}

static void
add_seam_easing (GSettings *settings, AdwPreferencesGroup *group, const char *key,
                 const char *title, const char *subtitle)
{
    AdwComboRow *row = ADW_COMBO_ROW (adw_combo_row_new ());

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    if (subtitle != NULL)
        adw_action_row_set_subtitle (ADW_ACTION_ROW (row), subtitle);
    adw_combo_row_set_model (row, G_LIST_MODEL (gtk_string_list_new (seam_easings)));
    g_settings_bind_with_mapping (settings, key, row, "selected", G_SETTINGS_BIND_DEFAULT,
                                  easing_get_mapping, easing_set_mapping, NULL, NULL);
    adw_preferences_group_add (group, GTK_WIDGET (row));
}

/* seam-color: a CSS color, edited with a color button. */
static void
sync_seam_color (GtkColorDialogButton *button)
{
    GSettings *settings = g_object_get_data (G_OBJECT (button), "seam-settings");
    g_autofree char *value = g_settings_get_string (settings, "seam-color");
    GdkRGBA color;

    if (!gdk_rgba_parse (&color, value))
        gdk_rgba_parse (&color, "#000000");
    g_signal_handlers_block_matched (button, G_SIGNAL_MATCH_DATA, 0, 0, NULL, NULL, settings);
    gtk_color_dialog_button_set_rgba (button, &color);
    g_signal_handlers_unblock_matched (button, G_SIGNAL_MATCH_DATA, 0, 0, NULL, NULL, settings);
}

static void
on_seam_color_set (GSettings *settings, GParamSpec *pspec, GtkColorDialogButton *button)
{
    const GdkRGBA *color = gtk_color_dialog_button_get_rgba (button);
    g_autofree char *value = g_strdup_printf ("#%02x%02x%02x",
                                              (int) round (color->red * 255),
                                              (int) round (color->green * 255),
                                              (int) round (color->blue * 255));
    g_autofree char *current = g_settings_get_string (settings, "seam-color");

    if (!g_str_equal (current, value))
        g_settings_set_string (settings, "seam-color", value);
}

static void
add_seam_color (GSettings *settings, AdwPreferencesGroup *group)
{
    GtkWidget *row = adw_action_row_new ();
    GtkColorDialogButton *button =
        GTK_COLOR_DIALOG_BUTTON (gtk_color_dialog_button_new (gtk_color_dialog_new ()));

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), _("Color"));
    gtk_color_dialog_set_with_alpha (gtk_color_dialog_button_get_dialog (button), FALSE);
    gtk_widget_set_valign (GTK_WIDGET (button), GTK_ALIGN_CENTER);
    adw_action_row_add_suffix (ADW_ACTION_ROW (row), GTK_WIDGET (button));
    adw_action_row_set_activatable_widget (ADW_ACTION_ROW (row), GTK_WIDGET (button));

    g_object_set_data_full (G_OBJECT (button), "seam-settings", g_object_ref (settings), g_object_unref);
    sync_seam_color (button);
    g_signal_connect_swapped (button, "notify::rgba", G_CALLBACK (on_seam_color_set), settings);
    g_signal_connect_object (settings, "changed::seam-color", G_CALLBACK (sync_seam_color),
                             button, G_CONNECT_SWAPPED);
    adw_preferences_group_add (group, row);
}

static void
on_seam_advanced_activated (CcTurtleWindowsPanel *self)
{
    AdwToolbarView *toolbar = ADW_TOOLBAR_VIEW (adw_toolbar_view_new ());
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE (adw_preferences_page_new ());
    AdwPreferencesGroup *group;

    adw_toolbar_view_add_top_bar (toolbar, adw_header_bar_new ());
    adw_toolbar_view_set_content (toolbar, GTK_WIDGET (page));
    adw_preferences_page_set_description (page,
        _("Development settings for the seam: the bar where two workspaces meet while "
          "switching workspaces on the desktop. It grows out of the edge the next workspace "
          "comes from, lets go and slides across, then shrinks into the far edge. "
          "For trying out what feels right; these may change or go away."));

    group = add_dim_group (page, _("Seam"), NULL);
    add_seam_switch (self->settings, group, "seam", _("Show Seam"), NULL);
    add_seam_switch (self->settings, group, "seam-with-wallpaper-slide", _("With Slide Wallpaper Too"),
                     _("Also draw it when the wallpaper slides"));

    group = add_dim_group (page, _("Size"), NULL);
    add_seam_spin (self->settings, group, "seam-stuck-width", _("Stuck Width"),
                   _("Pixels it grows to at the edge, before it lets go"), 0, 400, 1, 0);
    add_seam_spin (self->settings, group, "seam-sliding-width", _("Sliding Width"),
                   _("Pixels it grows on to after letting go; back to the stuck width before the far edge"),
                   0, 800, 1, 0);
    add_seam_spin (self->settings, group, "seam-growth", _("Growth Multiplier"),
                   _("Pixels of width per pixel the workspaces move"), 0.01, 10, 0.05, 2);
    add_seam_easing (self->settings, group, "seam-start-easing", _("Start Easing"),
                     _("The curve of growing, out of the edge and on while sliding"));
    add_seam_easing (self->settings, group, "seam-end-easing", _("End Easing"),
                     _("The curve of shrinking, back down and into the far edge"));

    group = add_dim_group (page, _("Motion"), NULL);
    add_seam_easing (self->settings, group, "seam-slide-easing", _("Slide Easing"),
                     _("The curve of sliding across, between the edges"));

    group = add_dim_group (page, _("Look"), NULL);
    cc_turtle_add_percent_scale (self->settings, group, "seam-opacity", _("Opacity"), NULL,
                                 0.0, 1.0, 0.01);
    add_seam_color (self->settings, group);

    group = add_dim_group (page, _("Wallpaper"), NULL);
    add_seam_switch (self->settings, group, "seam-wallpaper-follows", _("Wallpaper Follows the Seam"),
                     _("With Slide Wallpaper on, the two wallpapers meet at the seam's middle"));

    cc_panel_push_subpage (CC_PANEL (self),
                           adw_navigation_page_new (GTK_WIDGET (toolbar), _("Seam Look")));
}

/* ---- App switcher ------------------------------------------------------- */

/* current-workspace-only <-> the selected picture (0: All Workspaces). */
static gboolean
app_switcher_get_mapping (GValue *value, GVariant *variant, gpointer data)
{
    g_value_set_uint (value, g_variant_get_boolean (variant) ? 1 : 0);
    return TRUE;
}

static GVariant *
app_switcher_set_mapping (const GValue *value, const GVariantType *type, gpointer data)
{
    return g_variant_new_boolean (g_value_get_uint (value) == 1);
}

static void
sync_app_switcher_description (CcTurtleWindowsPanel *self)
{
    g_auto(GStrv) bindings = NULL;
    guint keyval = 0;
    GdkModifierType mods = 0;

    if (self->wm_keybindings_settings != NULL)
        bindings = g_settings_get_strv (self->wm_keybindings_settings, "switch-applications");

    if (bindings != NULL && bindings[0] != NULL &&
        gtk_accelerator_parse (bindings[0], &keyval, &mods)) {
        g_autofree char *label = gtk_accelerator_get_label (keyval, mods);
        g_autofree char *description = g_strdup_printf (_("Apps shown when pressing %s"), label);
        adw_preferences_group_set_description (self->app_switcher_group, description);
    } else {
        adw_preferences_group_set_description (self->app_switcher_group, NULL);
    }
}

/* ---- Reopen windows ----------------------------------------------------- */

static void
query_supports_restore_cb (GObject *source_object, GAsyncResult *result, gpointer data)
{
    g_autoptr(GVariant) value = NULL;
    g_autoptr(GError) error = NULL;
    gboolean supported = FALSE;

    value = g_dbus_connection_call_finish (G_DBUS_CONNECTION (source_object), result, &error);
    if (value != NULL) {
        g_autoptr(GVariant) unwrapped = NULL;
        g_variant_get (value, "(v)", &unwrapped);
        supported = g_variant_get_boolean (unwrapped);
    } else if (g_error_matches (error, G_IO_ERROR, G_IO_ERROR_CANCELLED)) {
        return;
    } else {
        g_debug ("Failed to query RestoreSupported: %s", error->message);
    }

    gtk_widget_set_visible (GTK_WIDGET (CC_TURTLE_WINDOWS_PANEL (data)->save_restore_row),
                            supported);
}

static void
check_session_supports_save_restore (CcTurtleWindowsPanel *self)
{
    g_autoptr(GDBusConnection) bus = g_bus_get_sync (G_BUS_TYPE_SESSION, NULL, NULL);

    if (bus == NULL)
        return;

    g_dbus_connection_call (
        bus, "org.gnome.SessionManager", "/org/gnome/SessionManager",
        "org.freedesktop.DBus.Properties", "Get",
        g_variant_new ("(ss)", "org.gnome.SessionManager", "RestoreSupported"),
        G_VARIANT_TYPE ("(v)"), G_DBUS_CALL_FLAGS_NONE, -1,
        cc_panel_get_cancellable (CC_PANEL (self)),
        query_supports_restore_cb, self);
}

/* ---- Picture-in-Picture ------------------------------------------------- */

static void
setup_pip (CcTurtleWindowsPanel *self)
{
    if (!cc_turtle_pip_schema_exists ())
        return;

    self->pip_settings = g_settings_new (PIP_SCHEMA);
    g_settings_bind (self->pip_settings, "enabled",
                     self->pip_enabled_switch, "active", G_SETTINGS_BIND_DEFAULT);
    g_settings_bind (self->pip_settings, "all-workspaces",
                     self->pip_tag_along_row, "active", G_SETTINGS_BIND_DEFAULT);
    gtk_widget_set_visible (GTK_WIDGET (self->pip_group), TRUE);
}

static void
on_pip_advanced_activated (CcTurtleWindowsPanel *self)
{
    cc_turtle_pip_push_advanced_page (CC_PANEL (self));
}

/* ---- Panel -------------------------------------------------------------- */

static void
cc_turtle_windows_panel_finalize (GObject *object)
{
    CcTurtleWindowsPanel *self = CC_TURTLE_WINDOWS_PANEL (object);

    g_clear_object (&self->settings);
    g_clear_object (&self->pip_settings);
    g_clear_object (&self->mutter_settings);
    g_clear_object (&self->app_switcher_settings);
    g_clear_object (&self->wm_keybindings_settings);
    g_clear_object (&self->session_settings);

    G_OBJECT_CLASS (cc_turtle_windows_panel_parent_class)->finalize (object);
}

static void
cc_turtle_windows_panel_class_init (CcTurtleWindowsPanelClass *klass)
{
    GObjectClass *object_class = G_OBJECT_CLASS (klass);
    GtkWidgetClass *widget_class = GTK_WIDGET_CLASS (klass);

    object_class->finalize = cc_turtle_windows_panel_finalize;

    g_type_ensure (CC_TYPE_TURTLE_CHOICE_ROW);
    g_type_ensure (CC_TYPE_ILLUSTRATED_ROW);

    gtk_widget_class_set_template_from_resource (widget_class,
                                                 "/org/gnome/control-center/turtle/cc-turtle-windows-panel.ui");

    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, page);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, background_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, background_click_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, dim_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, dim_switch);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, dim_advanced_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, dragging_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, drag_without_forward_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, bring_forward_dragging_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, edge_tiling_switch);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, save_restore_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, app_switcher_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, app_switcher_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, quick_workspace_scroll_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, wallpaper_slide_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, seam_advanced_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, pip_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, pip_enabled_switch);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, pip_tag_along_row);

    gtk_widget_class_bind_template_callback (widget_class, on_background_click_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_pip_advanced_activated);
    gtk_widget_class_bind_template_callback (widget_class, on_dim_advanced_activated);
    gtk_widget_class_bind_template_callback (widget_class, on_seam_advanced_activated);
}

static void
cc_turtle_windows_panel_init (CcTurtleWindowsPanel *self)
{
    GSettingsSchemaSource *source;
    g_autoptr(GSettingsSchema) schema = NULL;

    g_resources_register (cc_turtle_get_resource ());
    gtk_widget_init_template (GTK_WIDGET (self));

    /* Stock GNOME settings. */
    self->mutter_settings = g_settings_new ("org.gnome.mutter");
    g_settings_bind (self->mutter_settings, "edge-tiling",
                     self->edge_tiling_switch, "active",
                     G_SETTINGS_BIND_DEFAULT);

    cc_turtle_choice_row_add_option (self->app_switcher_row, _("_All Workspaces"),
                                     _("Every open app"), ASSETS "switcher-all@2x.webm");
    cc_turtle_choice_row_add_option (self->app_switcher_row, _("_Current Workspace"),
                                     _("Only apps on this workspace"), ASSETS "switcher-current@2x.webm");
    self->app_switcher_settings = g_settings_new ("org.gnome.shell.app-switcher");
    g_settings_bind_with_mapping (self->app_switcher_settings, "current-workspace-only",
                                  self->app_switcher_row, "selected", G_SETTINGS_BIND_DEFAULT,
                                  app_switcher_get_mapping, app_switcher_set_mapping, NULL, NULL);
    self->wm_keybindings_settings = g_settings_new ("org.gnome.desktop.wm.keybindings");
    g_signal_connect_object (self->wm_keybindings_settings, "changed::switch-applications",
                             G_CALLBACK (sync_app_switcher_description), self, G_CONNECT_SWAPPED);
    sync_app_switcher_description (self);

    self->session_settings = g_settings_new ("org.gnome.desktop.session");
    g_settings_bind (self->session_settings, "save-restore",
                     self->save_restore_row, "active",
                     G_SETTINGS_BIND_DEFAULT);
    check_session_supports_save_restore (self);

    /* Turtle Shell settings. */
    source = g_settings_schema_source_get_default ();
    if (source != NULL)
        schema = g_settings_schema_source_lookup (source, TURTLE_SCHEMA, TRUE);

    if (schema != NULL)
        self->settings = g_settings_new (TURTLE_SCHEMA);

    if (has_key (self->settings, "quick-workspace-scroll"))
        g_settings_bind (self->settings, "quick-workspace-scroll",
                         self->quick_workspace_scroll_row, "active",
                         G_SETTINGS_BIND_DEFAULT);
    else
        gtk_widget_set_visible (GTK_WIDGET (self->quick_workspace_scroll_row), FALSE);

    if (has_key (self->settings, "wallpaper-slide"))
        g_settings_bind (self->settings, "wallpaper-slide",
                         self->wallpaper_slide_row, "active",
                         G_SETTINGS_BIND_DEFAULT);
    else
        gtk_widget_set_visible (GTK_WIDGET (self->wallpaper_slide_row), FALSE);
    gtk_widget_set_visible (GTK_WIDGET (self->seam_advanced_row), has_key (self->settings, "seam"));

    setup_background_windows (self);
    setup_dragging (self);
    setup_pip (self);
}
