/* cc-turtle-windows-panel.c
 *
 * Windows panel (id "windows"): a hub with six subpages — Background Windows
 * (Click Behavior, Dimming with cross-link to Appearance), Dragging Files
 * (Behavior, Timing), Title Bar (Buttons editor, Click Actions), Minimize
 * (Animation, Timing, Genie Shape), Picture-in-Picture (controls, On Hover,
 * Overview, Window Titles), and Tiling & Session (Edge Tiling, Reopen Windows).
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-windows-panel.h"
#include "cc-turtle-button-layout.h"
#include "cc-turtle-choice-row.h"
#include "cc-turtle-minimize-page.h"
#include "cc-turtle-pip-page.h"
#include "cc-turtle-resources.h"
#include "cc-turtle-rows.h"
#include "shell/cc-window.h"

#include "cc-illustrated-row.h"
#include "cc-list-row.h"

#include <glib/gi18n.h>

#define TURTLE_SCHEMA "org.gnome.shell.turtle"
#define PIP_SCHEMA "org.gnome.shell.turtle.pip"
#define MINIMIZE_SCHEMA "org.gnome.shell.turtle.minimize-animation"
#define WM_SCHEMA "org.gnome.desktop.wm.preferences"
#define ASSETS "/org/gnome/control-center/turtle/assets/"

/* background-click, in the order of the pictures. */
static const char *const BACKGROUND_CLICK_MODES[] = {
    "click-through",
    "bring-forward",
    "when-covered",
};

static const char *const BACKGROUND_CLICK_LABELS[] = {
    N_("Click Through"),
    N_("Bring Forward"),
    N_("When Covered"),
};

/* minimize-animation effect, in the order of the pictures. */
static const char *const MINIMIZE_EFFECTS[] = {
    "genie",
    "scale",
};

static const char *const MINIMIZE_EFFECT_LABELS[] = {
    N_("Genie"),
    N_("Scale"),
};

/* pip snap-to, in the order of the menu (cc-turtle-windows-panel.blp). */
static const char *const PIP_SNAP_MODES[] = {
    "off",
    "edges",
    "corners",
};

static const char *const PIP_SNAP_SUBTITLES[] = {
    N_("They stay wherever you put them"),
    N_("Drag or throw them to any edge or corner of the screen"),
    N_("Drag or throw them to a corner of the screen"),
};

/* pip hover-action, in the order of the pictures. */
static const char *const PIP_HOVER_ACTIONS[] = {
    "stay",
    "dodge",
    "ghost",
};

static const char *const DIM_STYLES[] = { "darken", "tint", NULL };
static const char *const DIM_STYLE_LABELS[] = { N_("Darken"), N_("Wallpaper Tint"), NULL };
static const char *const DIM_STYLE_SUBTITLES[] = {
    N_("Make dimmed windows darker"),
    N_("Tint dimmed windows to your wallpaper color"),
    NULL,
};

/* What clicking a title bar can do (the titlebar actions enum), in menu
 * order. Not toggle-shade: Mutter 51 does nothing for it (no case in
 * meta-wayland-gtk-shell.c), so it shows as None. */
static const char *const TITLE_BAR_ACTIONS[] = {
    "toggle-maximize",
    "toggle-maximize-horizontally",
    "toggle-maximize-vertically",
    "minimize",
    "lower",
    "menu",
    "none",
};
static const char *const TITLE_BAR_ACTION_LABELS[] = {
    N_("Maximize"),
    N_("Maximize Horizontally"),
    N_("Maximize Vertically"),
    N_("Minimize"),
    N_("Send to Back"),
    N_("Menu"),
    N_("None"),
};
G_STATIC_ASSERT (G_N_ELEMENTS (TITLE_BAR_ACTIONS) == G_N_ELEMENTS (TITLE_BAR_ACTION_LABELS));

struct _CcTurtleWindowsPanel {
    CcPanel parent_instance;

    GSettings *settings;
    GSettings *pip_settings;
    GSettings *minimize_settings;
    GSettings *mutter_settings;
    GSettings *session_settings;
    GSettings *wm_settings;
    gboolean updating;

    AdwPreferencesPage *page;
    CcListRow *background_nav_row;
    CcListRow *dragging_nav_row;
    CcListRow *minimize_nav_row;
    CcListRow *pip_nav_row;

    CcTurtleChoiceRow *background_click_row;
    AdwPreferencesGroup *dim_group;
    CcIllustratedRow *dim_row;
    GtkSwitch *dim_switch;
    GtkWidget *dim_style_row;
    GtkWidget *dim_advanced_row;

    GtkSwitch *drag_background_switch;
    GtkSwitch *raise_hover_switch;
    AdwPreferencesGroup *dragging_timing_group;

    AdwPreferencesPage *minimize_page;
    CcTurtleChoiceRow *minimize_effect_row;

    GtkSwitch *edge_tiling_switch;
    AdwSwitchRow *save_restore_row;

    AdwPreferencesGroup *title_buttons_group;
    AdwPreferencesGroup *title_actions_group;

    AdwPreferencesPage *pip_page;
    GtkSwitch *pip_enabled_switch;
    AdwSwitchRow *pip_tag_along_row;
    AdwComboRow *pip_snap_row;
    AdwSwitchRow *pip_gap_row;
    AdwPreferencesGroup *pip_hover_group;
    CcTurtleChoiceRow *pip_hover_row;
};

CC_PANEL_REGISTER (CcTurtleWindowsPanel, cc_turtle_windows_panel)

static guint
find_index (const char *const *values, gsize n, const char *value)
{
    for (gsize i = 0; i < n; i++) {
        if (g_strcmp0 (values[i], value) == 0)
            return (guint) i;
    }
    return 0;
}

/* Opens Appearance → Shell Appearance → Background Window Dimming. */
static void
open_appearance_advanced (CcPanel *panel, const char *focus)
{
    GtkRoot *root = gtk_widget_get_root (GTK_WIDGET (panel));
    g_autoptr(GError) error = NULL;
    GVariantBuilder builder;

    if (!CC_IS_WINDOW (root))
        return;

    g_variant_builder_init (&builder, G_VARIANT_TYPE ("av"));
    g_variant_builder_add (&builder, "v", g_variant_new_string ("shell-advanced"));
    g_variant_builder_add (&builder, "v", g_variant_new_string (focus));
    if (!cc_window_set_active_panel_from_id (CC_WINDOW (root), "background",
                                             g_variant_builder_end (&builder), &error))
        g_warning ("Failed to open Appearance: %s", error->message);
}

/* ---- Background Windows ------------------------------------------------- */

static void
sync_background_click (CcTurtleWindowsPanel *self)
{
    g_autofree char *mode = g_settings_get_string (self->settings, "background-click");
    guint selected = find_index (BACKGROUND_CLICK_MODES, G_N_ELEMENTS (BACKGROUND_CLICK_MODES), mode);
    gboolean holds_clicks = selected != 0;
    gboolean dimming = holds_clicks && g_settings_get_boolean (self->settings, "dim-background-windows");

    self->updating = TRUE;
    cc_turtle_choice_row_set_selected (self->background_click_row, selected);
    self->updating = FALSE;

    cc_list_row_set_secondary_label (self->background_nav_row, _(BACKGROUND_CLICK_LABELS[selected]));

    /* Dimming only matters while clicks are held back. */
    gtk_widget_set_visible (GTK_WIDGET (self->dim_group), holds_clicks);
    if (self->dim_style_row != NULL)
        gtk_widget_set_visible (self->dim_style_row, dimming);
    if (self->dim_advanced_row != NULL)
        gtk_widget_set_visible (self->dim_advanced_row, dimming);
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
on_dim_advanced_activated (CcTurtleWindowsPanel *self)
{
    open_appearance_advanced (CC_PANEL (self), "dimming");
}

static void
setup_background_windows (CcTurtleWindowsPanel *self)
{
    if (!cc_turtle_settings_has_key (self->settings, "background-click") ||
        !cc_turtle_settings_has_key (self->settings, "dim-background-windows"))
        return;

    cc_turtle_choice_row_add_option (self->background_click_row, _("Click _Through"),
                                     _("Clicks go straight into any window"),
                                     ASSETS "click-through@2x.webm");
    cc_turtle_choice_row_add_option (self->background_click_row, _("_Bring Forward"),
                                     _("First click only raises the window"),
                                     ASSETS "bring-forward@2x.webm");
    cc_turtle_choice_row_add_option (self->background_click_row, _("When C_overed"),
                                     _("Only overlapping windows need a click"),
                                     ASSETS "when-covered@2x.webm");

    g_settings_bind (self->settings, "dim-background-windows",
                     self->dim_switch, "active", G_SETTINGS_BIND_DEFAULT);

    /* Dimming Style (the same setting as in Appearance) and the link to
     * the rest of the dimming look. */
    if (cc_turtle_settings_has_key (self->settings, "dim-style")) {
        g_autoptr(GPtrArray) labels = g_ptr_array_new ();
        g_autoptr(GPtrArray) subtitles = g_ptr_array_new ();

        for (guint i = 0; DIM_STYLE_LABELS[i] != NULL; i++) {
            g_ptr_array_add (labels, (gpointer) _(DIM_STYLE_LABELS[i]));
            g_ptr_array_add (subtitles, (gpointer) _(DIM_STYLE_SUBTITLES[i]));
        }
        g_ptr_array_add (labels, NULL);
        g_ptr_array_add (subtitles, NULL);

        self->dim_style_row = cc_turtle_toggle_row_new (self->settings, "dim-style", _("Dimming _Style"),
                                                        DIM_STYLES,
                                                        (const char *const *) labels->pdata,
                                                        (const char *const *) subtitles->pdata);
        adw_preferences_group_add (self->dim_group, self->dim_style_row);

        self->dim_advanced_row = cc_turtle_nav_row_new (_("_Advanced"),
                                                        _("Tune dimming tone, opacity, and blur in Appearance"),
                                                        _("Appearance"));
        g_signal_connect_object (self->dim_advanced_row, "activated",
                                 G_CALLBACK (on_dim_advanced_activated), self, G_CONNECT_SWAPPED);
        adw_preferences_group_add (self->dim_group, self->dim_advanced_row);
    }

    g_signal_connect_object (self->settings, "changed::background-click",
                             G_CALLBACK (sync_background_click), self, G_CONNECT_SWAPPED);
    g_signal_connect_object (self->settings, "changed::dim-background-windows",
                             G_CALLBACK (sync_background_click), self, G_CONNECT_SWAPPED);
    sync_background_click (self);

    gtk_widget_set_visible (GTK_WIDGET (self->background_nav_row), TRUE);
}

/* ---- Dragging Files ----------------------------------------------------- */

static const char *const DRAGGING_TIMING_KEYS[] = { "bring-forward-while-dragging-delay", NULL };

static void
setup_dragging (CcTurtleWindowsPanel *self)
{
    if (!cc_turtle_settings_has_key (self->settings, "drag-without-bringing-forward") ||
        !cc_turtle_settings_has_key (self->settings, "bring-forward-while-dragging"))
        return;

    g_settings_bind (self->settings, "drag-without-bringing-forward",
                     self->drag_background_switch, "active", G_SETTINGS_BIND_DEFAULT);
    g_settings_bind (self->settings, "bring-forward-while-dragging",
                     self->raise_hover_switch, "active", G_SETTINGS_BIND_DEFAULT);

    if (cc_turtle_settings_has_key (self->settings, "bring-forward-while-dragging-delay")) {
        cc_turtle_group_add_restore_defaults (self->dragging_timing_group, self->settings,
                                              DRAGGING_TIMING_KEYS);
        adw_preferences_group_add (self->dragging_timing_group,
                                   cc_turtle_scale_row_new (self->settings, "bring-forward-while-dragging-delay",
                                                            _("_Hover Delay"),
                                                            _("How long to hold a file over a window before it comes forward"),
                                                            100, 3000, 50, CC_TURTLE_UNIT_MS));
        g_settings_bind (self->settings, "bring-forward-while-dragging",
                         self->dragging_timing_group, "visible", G_SETTINGS_BIND_GET);
    }

    gtk_widget_set_visible (GTK_WIDGET (self->dragging_nav_row), TRUE);
}

/* ---- Minimize ----------------------------------------------------------- */

static gboolean
minimize_effect_get_mapping (GValue *value, GVariant *variant, gpointer data)
{
    g_value_set_uint (value, find_index (MINIMIZE_EFFECTS, G_N_ELEMENTS (MINIMIZE_EFFECTS),
                                         g_variant_get_string (variant, NULL)));
    return TRUE;
}

static GVariant *
minimize_effect_set_mapping (const GValue *value, const GVariantType *type, gpointer data)
{
    guint selected = g_value_get_uint (value);

    return g_variant_new_string (MINIMIZE_EFFECTS[MIN (selected, G_N_ELEMENTS (MINIMIZE_EFFECTS) - 1)]);
}

static void
sync_minimize_label (CcTurtleWindowsPanel *self)
{
    g_autofree char *effect = g_settings_get_string (self->minimize_settings, "effect");
    guint idx = find_index (MINIMIZE_EFFECTS, G_N_ELEMENTS (MINIMIZE_EFFECTS), effect);

    cc_list_row_set_secondary_label (self->minimize_nav_row, _(MINIMIZE_EFFECT_LABELS[idx]));
}

static void
setup_minimize (CcTurtleWindowsPanel *self)
{
    self->minimize_settings = cc_turtle_settings_new_if_installed (MINIMIZE_SCHEMA);
    if (!cc_turtle_settings_has_key (self->minimize_settings, "effect"))
        return;

    cc_turtle_choice_row_add_option (self->minimize_effect_row, _("_Genie"),
                                     _("Funnel windows smoothly into the dock"),
                                     ASSETS "minimize-genie@2x.webm");
    cc_turtle_choice_row_add_option (self->minimize_effect_row, _("_Scale"),
                                     _("Shrink windows evenly into the dock"),
                                     ASSETS "minimize-scale@2x.webm");
    g_settings_bind_with_mapping (self->minimize_settings, "effect",
                                  self->minimize_effect_row, "selected", G_SETTINGS_BIND_DEFAULT,
                                  minimize_effect_get_mapping, minimize_effect_set_mapping, NULL, NULL);
    g_signal_connect_object (self->minimize_settings, "changed::effect",
                             G_CALLBACK (sync_minimize_label), self, G_CONNECT_SWAPPED);
    sync_minimize_label (self);

    cc_turtle_minimize_populate_page (self->minimize_page);
    gtk_widget_set_visible (GTK_WIDGET (self->minimize_nav_row), TRUE);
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

/* ---- Title Bar Buttons and Actions --------------------------------------- */

static const char *const TITLE_BUTTONS_KEYS[] = { "button-layout", NULL };
static const char *const TITLE_ACTIONS_KEYS[] = {
    "action-double-click-titlebar",
    "action-middle-click-titlebar",
    "action-right-click-titlebar",
    NULL,
};

static gboolean
title_bar_action_get_mapping (GValue *value, GVariant *variant, gpointer data)
{
    const char *action = g_variant_get_string (variant, NULL);

    if (g_str_equal (action, "toggle-shade"))
        action = "none";
    for (guint i = 0; i < G_N_ELEMENTS (TITLE_BAR_ACTIONS); i++) {
        if (g_str_equal (TITLE_BAR_ACTIONS[i], action)) {
            g_value_set_uint (value, i);
            return TRUE;
        }
    }
    return FALSE;
}

static GVariant *
title_bar_action_set_mapping (const GValue *value, const GVariantType *type, gpointer data)
{
    guint selected = g_value_get_uint (value);

    if (selected >= G_N_ELEMENTS (TITLE_BAR_ACTIONS))
        return NULL;
    return g_variant_new_string (TITLE_BAR_ACTIONS[selected]);
}

static void
add_title_bar_action_row (CcTurtleWindowsPanel *self, const char *key, const char *title)
{
    GtkWidget *row = adw_combo_row_new ();
    g_autoptr(GtkStringList) model = gtk_string_list_new (NULL);

    for (guint i = 0; i < G_N_ELEMENTS (TITLE_BAR_ACTION_LABELS); i++)
        gtk_string_list_append (model, _(TITLE_BAR_ACTION_LABELS[i]));
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    adw_preferences_row_set_use_underline (ADW_PREFERENCES_ROW (row), TRUE);
    adw_combo_row_set_model (ADW_COMBO_ROW (row), G_LIST_MODEL (model));
    g_settings_bind_with_mapping (self->wm_settings, key, row, "selected", G_SETTINGS_BIND_DEFAULT,
                                  title_bar_action_get_mapping, title_bar_action_set_mapping,
                                  NULL, NULL);
    adw_preferences_group_add (self->title_actions_group, row);
}

static void
setup_title_bar (CcTurtleWindowsPanel *self)
{
    self->wm_settings = g_settings_new (WM_SCHEMA);

    adw_preferences_group_add (self->title_buttons_group,
                               cc_turtle_button_layout_new (self->wm_settings, "button-layout"));
    cc_turtle_group_add_restore_defaults (self->title_buttons_group, self->wm_settings,
                                          TITLE_BUTTONS_KEYS);

    add_title_bar_action_row (self, "action-double-click-titlebar", _("_Double Click"));
    add_title_bar_action_row (self, "action-middle-click-titlebar", _("_Middle Click"));
    add_title_bar_action_row (self, "action-right-click-titlebar", _("_Secondary Click"));
    cc_turtle_group_add_restore_defaults (self->title_actions_group, self->wm_settings,
                                          TITLE_ACTIONS_KEYS);
}

/* ---- Picture-in-Picture ------------------------------------------------- */

static void
sync_pip_label (CcTurtleWindowsPanel *self)
{
    gboolean enabled = g_settings_get_boolean (self->pip_settings, "enabled");

    cc_list_row_set_secondary_label (self->pip_nav_row, enabled ? _("On") : _("Off"));
}

static gboolean
pip_snap_get_mapping (GValue *value, GVariant *variant, gpointer data)
{
    g_value_set_uint (value, find_index (PIP_SNAP_MODES, G_N_ELEMENTS (PIP_SNAP_MODES),
                                         g_variant_get_string (variant, NULL)));
    return TRUE;
}

static GVariant *
pip_snap_set_mapping (const GValue *value, const GVariantType *type, gpointer data)
{
    guint selected = g_value_get_uint (value);

    return g_variant_new_string (PIP_SNAP_MODES[MIN (selected, G_N_ELEMENTS (PIP_SNAP_MODES) - 1)]);
}

static void
sync_pip_snap_subtitle (CcTurtleWindowsPanel *self)
{
    guint selected = adw_combo_row_get_selected (self->pip_snap_row);

    if (selected < G_N_ELEMENTS (PIP_SNAP_SUBTITLES))
        adw_action_row_set_subtitle (ADW_ACTION_ROW (self->pip_snap_row), _(PIP_SNAP_SUBTITLES[selected]));
}

/* Edge Gap matters to what snaps, and to what dodges to an edge. */
static void
sync_pip_gap_visible (CcTurtleWindowsPanel *self)
{
    g_autofree char *snap_to = g_settings_get_string (self->pip_settings, "snap-to");
    g_autofree char *hover_action = g_settings_get_string (self->pip_settings, "hover-action");

    gtk_widget_set_visible (GTK_WIDGET (self->pip_gap_row),
                            g_settings_get_boolean (self->pip_settings, "enabled") &&
                            (!g_str_equal (snap_to, "off") || g_str_equal (hover_action, "dodge")));
}

static gboolean
pip_hover_get_mapping (GValue *value, GVariant *variant, gpointer data)
{
    g_value_set_uint (value, find_index (PIP_HOVER_ACTIONS, G_N_ELEMENTS (PIP_HOVER_ACTIONS),
                                         g_variant_get_string (variant, NULL)));
    return TRUE;
}

static GVariant *
pip_hover_set_mapping (const GValue *value, const GVariantType *type, gpointer data)
{
    guint selected = g_value_get_uint (value);

    return g_variant_new_string (PIP_HOVER_ACTIONS[MIN (selected, G_N_ELEMENTS (PIP_HOVER_ACTIONS) - 1)]);
}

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
    /* Tag Along only matters while Picture-in-Picture is on. */
    g_settings_bind (self->pip_settings, "enabled",
                     self->pip_tag_along_row, "visible", G_SETTINGS_BIND_GET);
    /* Hidden with an older Turtle Shell. */
    if (cc_turtle_settings_has_key (self->pip_settings, "snap-to")) {
        g_signal_connect_object (self->pip_snap_row, "notify::selected",
                                 G_CALLBACK (sync_pip_snap_subtitle), self, G_CONNECT_SWAPPED);
        g_settings_bind_with_mapping (self->pip_settings, "snap-to",
                                      self->pip_snap_row, "selected", G_SETTINGS_BIND_DEFAULT,
                                      pip_snap_get_mapping, pip_snap_set_mapping, NULL, NULL);
        sync_pip_snap_subtitle (self);
        g_settings_bind (self->pip_settings, "enabled",
                         self->pip_snap_row, "visible", G_SETTINGS_BIND_GET);
    }
    if (cc_turtle_settings_has_key (self->pip_settings, "hover-action")) {
        cc_turtle_choice_row_add_option (self->pip_hover_row, _("S_tay"),
                                         _("Click and drag them like any window"),
                                         ASSETS "pip-stay@2x.webm");
        cc_turtle_choice_row_add_option (self->pip_hover_row, _("_Dodge"),
                                         _("Slide off to the other side of the screen"),
                                         ASSETS "pip-dodge@2x.webm");
        cc_turtle_choice_row_add_option (self->pip_hover_row, _("_Ghost"),
                                         _("Turn see-through and let clicks pass"),
                                         ASSETS "pip-ghost@2x.webm");
        g_settings_bind_with_mapping (self->pip_settings, "hover-action",
                                      self->pip_hover_row, "selected", G_SETTINGS_BIND_DEFAULT,
                                      pip_hover_get_mapping, pip_hover_set_mapping, NULL, NULL);
        g_settings_bind (self->pip_settings, "enabled",
                         self->pip_hover_group, "visible", G_SETTINGS_BIND_GET);
    }
    if (cc_turtle_settings_has_key (self->pip_settings, "snap-gap")) {
        g_settings_bind (self->pip_settings, "snap-gap",
                         self->pip_gap_row, "active", G_SETTINGS_BIND_DEFAULT);
        g_signal_connect_object (self->pip_settings, "changed",
                                 G_CALLBACK (sync_pip_gap_visible), self, G_CONNECT_SWAPPED);
        sync_pip_gap_visible (self);
    }
    g_signal_connect_object (self->pip_settings, "changed::enabled",
                             G_CALLBACK (sync_pip_label), self, G_CONNECT_SWAPPED);
    sync_pip_label (self);

    cc_turtle_pip_populate_page (self->pip_page);
    gtk_widget_set_visible (GTK_WIDGET (self->pip_nav_row), TRUE);
}

/* ---- Panel -------------------------------------------------------------- */

static void
cc_turtle_windows_panel_finalize (GObject *object)
{
    CcTurtleWindowsPanel *self = CC_TURTLE_WINDOWS_PANEL (object);

    g_clear_object (&self->settings);
    g_clear_object (&self->pip_settings);
    g_clear_object (&self->minimize_settings);
    g_clear_object (&self->mutter_settings);
    g_clear_object (&self->session_settings);
    g_clear_object (&self->wm_settings);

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
    g_type_ensure (CC_TYPE_LIST_ROW);

    gtk_widget_class_set_template_from_resource (widget_class,
                                                 "/org/gnome/control-center/turtle/cc-turtle-windows-panel.ui");

    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, page);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, background_nav_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, dragging_nav_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, minimize_nav_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, pip_nav_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, background_click_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, dim_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, dim_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, dim_switch);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, drag_background_switch);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, raise_hover_switch);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, dragging_timing_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, minimize_page);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, minimize_effect_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, edge_tiling_switch);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, save_restore_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, title_buttons_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, title_actions_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, pip_page);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, pip_enabled_switch);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, pip_tag_along_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, pip_snap_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, pip_gap_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, pip_hover_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWindowsPanel, pip_hover_row);

    gtk_widget_class_bind_template_callback (widget_class, on_background_click_changed);
}

static void
cc_turtle_windows_panel_init (CcTurtleWindowsPanel *self)
{
    g_resources_register (cc_turtle_get_resource ());
    gtk_widget_init_template (GTK_WIDGET (self));

    self->settings = cc_turtle_settings_new_if_installed (TURTLE_SCHEMA);
    if (self->settings != NULL) {
        setup_background_windows (self);
        setup_dragging (self);
    }

    setup_minimize (self);

    self->mutter_settings = g_settings_new ("org.gnome.mutter");
    g_settings_bind (self->mutter_settings, "edge-tiling",
                     self->edge_tiling_switch, "active", G_SETTINGS_BIND_DEFAULT);

    self->session_settings = g_settings_new ("org.gnome.desktop.session");
    g_settings_bind (self->session_settings, "save-restore",
                     self->save_restore_row, "active", G_SETTINGS_BIND_DEFAULT);
    check_session_supports_save_restore (self);

    setup_title_bar (self);
    setup_pip (self);
}
