/* cc-turtle-panel.c
 *
 * Desktop & Dock panel: Dock and Top Bar.
 * Window settings and Picture-in-Picture are in the Windows panel
 * (cc-turtle-windows-panel.c), workspace switching in the Workspaces panel
 * (cc-turtle-workspaces-panel.c); Spotlight and Clipboard History are in
 * the Spotlight panel (cc-turtle-spotlight-panel.c).
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-panel.h"
#include "cc-turtle-resources.h"
#include "cc-turtle-rows.h"
#include "shell/cc-window.h"

#include "cc-illustrated-row.h"
#include "cc-list-row.h"

#include <glib/gi18n.h>

#define TURTLE_SCHEMA "org.gnome.shell.turtle"

enum {
    PROP_0,
    PROP_PARAMETERS,
};

static const char *const DOCK_HIDE_MODES[] = {
    "dodge-windows",
    "dodge-active",
    "always-hide",
    "overview-only",
};

static const char *const DOCK_HIDE_LABELS[] = {
    N_("Dodge Windows"),
    N_("Dodge Active Window"),
    N_("Always Hide"),
    N_("Overview Only"),
};

static const char *const DOCK_HIDE_SUBTITLES[] = {
    N_("Hide when covered by any window"),
    N_("Hide only when covered by the focused window"),
    N_("Stay hidden until revealed at the bottom edge"),
    N_("Only show in the overview"),
};

static const char *const DOCK_CLICK_ACTIONS[] = {
    "show-previews",
    "focus-first",
    "focus-only",
};

static const char *const DOCK_CLICK_SUBTITLES[] = {
    N_("Choose between an app’s windows"),
    N_("Click again for previews"),
    N_("Right-click to list all windows"),
};

/* Dock edge reveal slider notches, left to right (firmest -> instant touch). */
static const char *const DOCK_REVEAL_MODES[] = {
    "extra",
    "standard",
    "sensitive",
    "instant",
};

static const char *const DOCK_REVEAL_SUBTITLES[] = {
    N_("Strong push at the bottom edge"),
    N_("Standard push at the bottom edge"),
    N_("Light push at the bottom edge"),
    N_("Show immediately when touching the bottom edge"),
};

static const char *const PANEL_HIDE_MODES[] = {
    "fullscreen",
    "fullscreen-maximized",
    "fullscreen-maximized-tiled",
};

static const char *const PANEL_HIDE_LABELS[] = {
    N_("In Fullscreen"),
    N_("When Maximized"),
    N_("Maximized & Tiled"),
};

static const char *const PANEL_HIDE_SUBTITLES[] = {
    N_("Only hide for fullscreen windows"),
    N_("Hide for maximized and fullscreen windows"),
    N_("Hide for tiled, maximized, and fullscreen windows"),
};

static const char *const PANEL_REVEAL_MODES[] = {
    "never",
    "windowed",
    "always",
};

static const char *const PANEL_REVEAL_SUBTITLES[] = {
    N_("The overview brings the hidden top bar back"),
    N_("Push the top edge over maximized or tiled windows"),
    N_("Push the top edge over any window, even fullscreen"),
};

static const char *const PANEL_STYLES[] = {
    "transparent",
    "shadow",
    "solid",
};

static const char *const PANEL_STYLE_SUBTITLES[] = {
    N_("Clear on the desktop, black behind full-height windows"),
    N_("Fades from black at the top, black behind full-height windows"),
    N_("Always black"),
};

struct _CcTurtlePanel {
    CcPanel parent_instance;

    GSettings *settings;
    GSettings *interface_settings;
    gboolean updating;

    AdwPreferencesPage *page;
    CcListRow *dock_nav_row;
    CcListRow *top_bar_nav_row;

    AdwComboRow *dock_hide_mode_row;
    AdwPreferencesGroup *dock_visibility_group;
    GtkWidget *dock_slide_duration_row;
    AdwActionRow *dock_reveal_row;
    GtkAdjustment *dock_reveal_adjustment;
    AdwComboRow *dock_click_action_row;
    AdwSwitchRow *dock_scroll_workspaces_row;
    AdwSwitchRow *dock_show_apps_button_row;
    AdwSwitchRow *dock_show_trash_row;
    CcIllustratedRow *dock_drop_minimize_row;
    GtkSwitch *dock_drop_minimize_switch;
    GtkScale *dock_icon_size_scale;
    GtkScale *dock_reveal_scale;
    GtkLabel *dock_icon_size_label;
    GtkAdjustment *dock_icon_size_adjustment;

    AdwComboRow *panel_hide_mode_row;
    AdwSwitchRow *panel_fullscreen_reveal_row;
    AdwComboRow *panel_edge_reveal_row;
    AdwComboRow *panel_style_row;
};

CC_PANEL_REGISTER (CcTurtlePanel, cc_turtle_panel)

static guint
find_choice_index (const char *const *choices, gsize n_choices, const char *value, guint fallback)
{
    for (gsize i = 0; i < n_choices; i++) {
        if (g_strcmp0 (choices[i], value) == 0)
            return (guint) i;
    }
    return fallback;
}

/* ---- Dock --------------------------------------------------------------- */

/* The dock only slides by itself on the desktop, with animations on. */
static void
sync_dock_slide_duration (CcTurtlePanel *self)
{
    g_autofree char *mode = NULL;

    if (self->dock_slide_duration_row == NULL)
        return;
    mode = g_settings_get_string (self->settings, "dock-hide-mode");
    gtk_widget_set_visible (self->dock_slide_duration_row,
                            g_strcmp0 (mode, "overview-only") != 0 &&
                            g_settings_get_boolean (self->interface_settings, "enable-animations"));
}

static void
setup_dock_slide_duration (CcTurtlePanel *self)
{
    /* Hidden with an older Turtle Shell. */
    if (!cc_turtle_settings_has_key (self->settings, "dock-slide-duration"))
        return;

    self->dock_slide_duration_row =
        cc_turtle_scale_row_new (self->settings, "dock-slide-duration", _("Animation _Duration"),
                                 _("Time for the dock to slide in or out"),
                                 0, 1000, 50, CC_TURTLE_UNIT_MS);
    adw_preferences_group_add (self->dock_visibility_group, self->dock_slide_duration_row);

    self->interface_settings = g_settings_new ("org.gnome.desktop.interface");
    g_signal_connect_object (self->interface_settings, "changed::enable-animations",
                             G_CALLBACK (sync_dock_slide_duration), self, G_CONNECT_SWAPPED);
    sync_dock_slide_duration (self);
}

static void
sync_dock_hide_mode (CcTurtlePanel *self)
{
    g_autofree char *val = g_settings_get_string (self->settings, "dock-hide-mode");
    guint idx = find_choice_index (DOCK_HIDE_MODES, G_N_ELEMENTS (DOCK_HIDE_MODES), val, 0);

    self->updating = TRUE;
    adw_combo_row_set_selected (self->dock_hide_mode_row, idx);
    self->updating = FALSE;

    adw_action_row_set_subtitle (ADW_ACTION_ROW (self->dock_hide_mode_row),
                                 _(DOCK_HIDE_SUBTITLES[idx]));
    cc_list_row_set_secondary_label (self->dock_nav_row, _(DOCK_HIDE_LABELS[idx]));
    gtk_widget_set_visible (GTK_WIDGET (self->dock_reveal_row),
                            g_strcmp0 (DOCK_HIDE_MODES[idx], "overview-only") != 0);
    sync_dock_slide_duration (self);
}

static void
on_dock_hide_mode_changed (CcTurtlePanel *self)
{
    guint idx;

    if (self->updating || !self->settings)
        return;

    idx = adw_combo_row_get_selected (self->dock_hide_mode_row);
    if (idx < G_N_ELEMENTS (DOCK_HIDE_MODES)) {
        g_settings_set_string (self->settings, "dock-hide-mode", DOCK_HIDE_MODES[idx]);
        sync_dock_hide_mode (self);
    }
}

static void
sync_dock_reveal (CcTurtlePanel *self)
{
    g_autofree char *val = g_settings_get_string (self->settings, "dock-pressure-sensitivity");
    guint idx = find_choice_index (DOCK_REVEAL_MODES, G_N_ELEMENTS (DOCK_REVEAL_MODES), val, 1);

    self->updating = TRUE;
    gtk_adjustment_set_value (self->dock_reveal_adjustment, (double) idx);
    self->updating = FALSE;

    adw_action_row_set_subtitle (self->dock_reveal_row, _(DOCK_REVEAL_SUBTITLES[idx]));
}

static void
on_dock_reveal_changed (CcTurtlePanel *self)
{
    double value;
    guint idx;
    g_autofree char *current = NULL;

    if (self->updating || !self->settings)
        return;

    value = gtk_adjustment_get_value (self->dock_reveal_adjustment);
    idx = (guint) CLAMP ((int) (value + 0.5), 0, (int) G_N_ELEMENTS (DOCK_REVEAL_MODES) - 1);
    if (value != (double) idx) {
        self->updating = TRUE;
        gtk_adjustment_set_value (self->dock_reveal_adjustment, (double) idx);
        self->updating = FALSE;
    }

    adw_action_row_set_subtitle (self->dock_reveal_row, _(DOCK_REVEAL_SUBTITLES[idx]));
    current = g_settings_get_string (self->settings, "dock-pressure-sensitivity");
    if (g_strcmp0 (current, DOCK_REVEAL_MODES[idx]) != 0)
        g_settings_set_string (self->settings, "dock-pressure-sensitivity", DOCK_REVEAL_MODES[idx]);
}

static void
sync_dock_click_action (CcTurtlePanel *self)
{
    g_autofree char *val = NULL;
    guint idx = 0;

    if (cc_turtle_settings_has_key (self->settings, "dock-click-action")) {
        val = g_settings_get_string (self->settings, "dock-click-action");
        idx = find_choice_index (DOCK_CLICK_ACTIONS, G_N_ELEMENTS (DOCK_CLICK_ACTIONS), val, 0);
    }

    self->updating = TRUE;
    adw_combo_row_set_selected (self->dock_click_action_row, idx);
    self->updating = FALSE;

    adw_action_row_set_subtitle (ADW_ACTION_ROW (self->dock_click_action_row),
                                 _(DOCK_CLICK_SUBTITLES[idx]));
}

static void
on_dock_click_action_changed (CcTurtlePanel *self)
{
    guint idx;

    if (self->updating || !cc_turtle_settings_has_key (self->settings, "dock-click-action"))
        return;

    idx = adw_combo_row_get_selected (self->dock_click_action_row);
    if (idx < G_N_ELEMENTS (DOCK_CLICK_ACTIONS)) {
        g_settings_set_string (self->settings, "dock-click-action", DOCK_CLICK_ACTIONS[idx]);
        sync_dock_click_action (self);
    }
}

static void
sync_icon_size (CcTurtlePanel *self)
{
    int size = g_settings_get_int (self->settings, "dock-icon-size");
    g_autofree char *text = g_strdup_printf ("%d px", size);

    self->updating = TRUE;
    gtk_adjustment_set_value (self->dock_icon_size_adjustment, (double) size);
    gtk_label_set_text (self->dock_icon_size_label, text);
    self->updating = FALSE;
}

static void
on_dock_icon_size_changed (CcTurtlePanel *self)
{
    int size;
    g_autofree char *text = NULL;

    if (self->updating || !self->settings)
        return;

    size = (int) gtk_adjustment_get_value (self->dock_icon_size_adjustment);
    size = CLAMP ((size / 2) * 2, 24, 64);
    text = g_strdup_printf ("%d px", size);
    gtk_label_set_text (self->dock_icon_size_label, text);

    if (g_settings_get_int (self->settings, "dock-icon-size") != size)
        g_settings_set_int (self->settings, "dock-icon-size", size);
}

/* ---- Top Bar ------------------------------------------------------------ */

static const char *
get_panel_reveal_mode (CcTurtlePanel *self)
{
    if (cc_turtle_settings_has_key (self->settings, "panel-edge-reveal-mode")) {
        g_autofree char *mode = g_settings_get_string (self->settings, "panel-edge-reveal-mode");
        guint idx = find_choice_index (PANEL_REVEAL_MODES, G_N_ELEMENTS (PANEL_REVEAL_MODES), mode, 0);
        return PANEL_REVEAL_MODES[idx];
    }
    return g_settings_get_boolean (self->settings, "panel-edge-reveal") ? "windowed" : "never";
}

static void
set_panel_reveal_mode (CcTurtlePanel *self, const char *mode)
{
    if (cc_turtle_settings_has_key (self->settings, "panel-edge-reveal-mode"))
        g_settings_set_string (self->settings, "panel-edge-reveal-mode", mode);
    if (cc_turtle_settings_has_key (self->settings, "panel-edge-reveal"))
        g_settings_set_boolean (self->settings, "panel-edge-reveal",
                                g_strcmp0 (mode, "never") != 0);
}

static void
sync_panel_controls (CcTurtlePanel *self)
{
    g_autofree char *hide_val = g_settings_get_string (self->settings, "panel-hide-mode");
    guint hide_idx = find_choice_index (PANEL_HIDE_MODES, G_N_ELEMENTS (PANEL_HIDE_MODES), hide_val, 0);
    gboolean fullscreen_only = (hide_idx == 0);
    const char *reveal_mode = get_panel_reveal_mode (self);
    guint reveal_idx = find_choice_index (PANEL_REVEAL_MODES, G_N_ELEMENTS (PANEL_REVEAL_MODES),
                                          reveal_mode, 0);

    self->updating = TRUE;
    adw_combo_row_set_selected (self->panel_hide_mode_row, hide_idx);
    adw_switch_row_set_active (self->panel_fullscreen_reveal_row,
                               g_strcmp0 (reveal_mode, "always") == 0);
    adw_combo_row_set_selected (self->panel_edge_reveal_row, reveal_idx);
    self->updating = FALSE;

    adw_action_row_set_subtitle (ADW_ACTION_ROW (self->panel_hide_mode_row),
                                 _(PANEL_HIDE_SUBTITLES[hide_idx]));
    cc_list_row_set_secondary_label (self->top_bar_nav_row, _(PANEL_HIDE_LABELS[hide_idx]));
    adw_action_row_set_subtitle (ADW_ACTION_ROW (self->panel_edge_reveal_row),
                                 _(PANEL_REVEAL_SUBTITLES[reveal_idx]));

    gtk_widget_set_visible (GTK_WIDGET (self->panel_fullscreen_reveal_row), fullscreen_only);
    gtk_widget_set_visible (GTK_WIDGET (self->panel_edge_reveal_row), !fullscreen_only);
}

static void
on_panel_hide_mode_changed (CcTurtlePanel *self)
{
    guint idx;

    if (self->updating || !self->settings)
        return;

    idx = adw_combo_row_get_selected (self->panel_hide_mode_row);
    if (idx < G_N_ELEMENTS (PANEL_HIDE_MODES)) {
        g_settings_set_string (self->settings, "panel-hide-mode", PANEL_HIDE_MODES[idx]);
        sync_panel_controls (self);
    }
}

static void
on_panel_fullscreen_reveal_changed (CcTurtlePanel *self)
{
    gboolean active;

    if (self->updating || !self->settings)
        return;

    active = adw_switch_row_get_active (self->panel_fullscreen_reveal_row);
    set_panel_reveal_mode (self, active ? "always" : "never");
    sync_panel_controls (self);
}

static void
on_panel_edge_reveal_changed (CcTurtlePanel *self)
{
    guint idx;

    if (self->updating || !self->settings)
        return;

    idx = adw_combo_row_get_selected (self->panel_edge_reveal_row);
    if (idx < G_N_ELEMENTS (PANEL_REVEAL_MODES)) {
        set_panel_reveal_mode (self, PANEL_REVEAL_MODES[idx]);
        sync_panel_controls (self);
    }
}

/* panel-transparent off means solid whatever panel-style says
 * (panelLook.js readPanelStyle()); both are written together. */
static void
sync_panel_style (CcTurtlePanel *self)
{
    guint idx = 0;

    if (cc_turtle_settings_has_key (self->settings, "panel-transparent") &&
        !g_settings_get_boolean (self->settings, "panel-transparent")) {
        idx = 2;
    } else if (cc_turtle_settings_has_key (self->settings, "panel-style")) {
        g_autofree char *val = g_settings_get_string (self->settings, "panel-style");
        idx = find_choice_index (PANEL_STYLES, G_N_ELEMENTS (PANEL_STYLES), val, 0);
    }

    self->updating = TRUE;
    adw_combo_row_set_selected (self->panel_style_row, idx);
    self->updating = FALSE;

    adw_action_row_set_subtitle (ADW_ACTION_ROW (self->panel_style_row),
                                 _(PANEL_STYLE_SUBTITLES[idx]));
}

static void
on_panel_style_changed (CcTurtlePanel *self)
{
    guint idx;

    if (self->updating || !self->settings)
        return;

    idx = adw_combo_row_get_selected (self->panel_style_row);
    if (idx >= G_N_ELEMENTS (PANEL_STYLES))
        return;
    if (cc_turtle_settings_has_key (self->settings, "panel-style"))
        g_settings_set_string (self->settings, "panel-style", PANEL_STYLES[idx]);
    if (cc_turtle_settings_has_key (self->settings, "panel-transparent"))
        g_settings_set_boolean (self->settings, "panel-transparent",
                                g_strcmp0 (PANEL_STYLES[idx], "solid") != 0);
    sync_panel_style (self);
}

static void
on_setting_changed (GSettings *settings, const char *key, CcTurtlePanel *self)
{
    if (g_strcmp0 (key, "dock-hide-mode") == 0)
        sync_dock_hide_mode (self);
    else if (g_strcmp0 (key, "dock-pressure-sensitivity") == 0)
        sync_dock_reveal (self);
    else if (g_strcmp0 (key, "dock-click-action") == 0)
        sync_dock_click_action (self);
    else if (g_strcmp0 (key, "dock-icon-size") == 0)
        sync_icon_size (self);
    else if (g_strcmp0 (key, "panel-hide-mode") == 0 ||
             g_strcmp0 (key, "panel-edge-reveal-mode") == 0 ||
             g_strcmp0 (key, "panel-edge-reveal") == 0)
        sync_panel_controls (self);
    else if (g_strcmp0 (key, "panel-style") == 0 ||
             g_strcmp0 (key, "panel-transparent") == 0)
        sync_panel_style (self);
}

/* Legacy "gnome-control-center turtle clipboard" redirect: Clipboard History
 * moved to the Spotlight panel. */
static gboolean
show_clipboard_idle (gpointer data)
{
    CcTurtlePanel *self = CC_TURTLE_PANEL (data);
    GtkRoot *root = gtk_widget_get_root (GTK_WIDGET (self));
    GVariantBuilder builder;

    if (!CC_IS_WINDOW (root))
        return G_SOURCE_REMOVE;

    g_variant_builder_init (&builder, G_VARIANT_TYPE ("av"));
    g_variant_builder_add (&builder, "v", g_variant_new_string ("clipboard"));
    cc_window_set_active_panel_from_id (CC_WINDOW (root), "spotlight",
                                        g_variant_builder_end (&builder), NULL);
    return G_SOURCE_REMOVE;
}

/* Legacy "gnome-control-center turtle extensions" redirect. */
static gboolean
show_extensions_idle (gpointer data)
{
    CcTurtlePanel *self = CC_TURTLE_PANEL (data);
    GtkRoot *root = gtk_widget_get_root (GTK_WIDGET (self));

    if (CC_IS_WINDOW (root))
        cc_window_set_active_panel_from_id (CC_WINDOW (root), "extensions", NULL, NULL);
    return G_SOURCE_REMOVE;
}

static void
select_subpage (CcPanel *panel, const char *tag)
{
    g_autoptr(GList) subpages = cc_panel_get_subpages (panel);

    for (GList *l = subpages; l != NULL; l = l->next) {
        AdwNavigationPage *sub = ADW_NAVIGATION_PAGE (l->data);
        if (g_strcmp0 (adw_navigation_page_get_tag (sub), tag) == 0) {
            g_ptr_array_add (cc_panel_get_navigation_stack (panel), sub);
            return;
        }
    }
    g_warning ("Invalid subpage: '%s'", tag);
}

static void
cc_turtle_panel_set_property (GObject *object, guint prop_id, const GValue *value, GParamSpec *pspec)
{
    CcTurtlePanel *self = CC_TURTLE_PANEL (object);

    switch (prop_id) {
    case PROP_PARAMETERS: {
        GVariant *parameters = g_value_get_variant (value);
        if (parameters != NULL && g_variant_n_children (parameters) > 0) {
            g_autoptr(GVariant) first = g_variant_get_child_value (parameters, 0);
            g_autoptr(GVariant) inner = g_variant_get_variant (first);
            if (g_variant_is_of_type (inner, G_VARIANT_TYPE_STRING)) {
                const char *arg = g_variant_get_string (inner, NULL);
                if (g_strcmp0 (arg, "clipboard") == 0) {
                    g_idle_add_full (G_PRIORITY_DEFAULT_IDLE, show_clipboard_idle,
                                     g_object_ref (self), g_object_unref);
                } else if (g_strcmp0 (arg, "extensions") == 0) {
                    g_idle_add_full (G_PRIORITY_DEFAULT_IDLE, show_extensions_idle,
                                     g_object_ref (self), g_object_unref);
                } else {
                    select_subpage (CC_PANEL (self), arg);
                }
            }
        }
        break;
    }

    default:
        G_OBJECT_WARN_INVALID_PROPERTY_ID (object, prop_id, pspec);
    }
}

static void
cc_turtle_panel_finalize (GObject *object)
{
    CcTurtlePanel *self = CC_TURTLE_PANEL (object);

    g_clear_object (&self->settings);
    g_clear_object (&self->interface_settings);

    G_OBJECT_CLASS (cc_turtle_panel_parent_class)->finalize (object);
}

static void
cc_turtle_panel_class_init (CcTurtlePanelClass *klass)
{
    GObjectClass *object_class = G_OBJECT_CLASS (klass);
    GtkWidgetClass *widget_class = GTK_WIDGET_CLASS (klass);

    object_class->finalize = cc_turtle_panel_finalize;
    object_class->set_property = cc_turtle_panel_set_property;

    g_object_class_override_property (object_class, PROP_PARAMETERS, "parameters");

    g_type_ensure (CC_TYPE_ILLUSTRATED_ROW);
    g_type_ensure (CC_TYPE_LIST_ROW);

    gtk_widget_class_set_template_from_resource (widget_class,
                                                 "/org/gnome/control-center/turtle/cc-turtle-panel.ui");

    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, page);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_nav_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, top_bar_nav_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_hide_mode_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_visibility_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_reveal_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_reveal_adjustment);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_click_action_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_scroll_workspaces_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_show_apps_button_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_show_trash_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_drop_minimize_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_drop_minimize_switch);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_icon_size_scale);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_reveal_scale);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_icon_size_label);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, dock_icon_size_adjustment);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, panel_hide_mode_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, panel_fullscreen_reveal_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, panel_edge_reveal_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtlePanel, panel_style_row);


    gtk_widget_class_bind_template_callback (widget_class, on_dock_hide_mode_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_dock_reveal_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_dock_click_action_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_dock_icon_size_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_panel_hide_mode_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_panel_fullscreen_reveal_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_panel_edge_reveal_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_panel_style_changed);
}

static void
cc_turtle_panel_init (CcTurtlePanel *self)
{
    GSettingsSchemaSource *source;
    g_autoptr(GSettingsSchema) schema = NULL;

    g_resources_register (cc_turtle_get_resource ());
    gtk_widget_init_template (GTK_WIDGET (self));
    cc_turtle_scale_ignore_scroll (GTK_WIDGET (self->dock_icon_size_scale));
    cc_turtle_scale_ignore_scroll (GTK_WIDGET (self->dock_reveal_scale));

    source = g_settings_schema_source_get_default ();
    if (source != NULL)
        schema = g_settings_schema_source_lookup (source, TURTLE_SCHEMA, TRUE);

    if (schema == NULL) {
        g_warning ("Missing GSettings schema %s; Turtle Shell controls disabled", TURTLE_SCHEMA);
        return;
    }

    self->settings = g_settings_new (TURTLE_SCHEMA);

    setup_dock_slide_duration (self);
    sync_dock_hide_mode (self);
    sync_dock_reveal (self);
    sync_dock_click_action (self);
    sync_icon_size (self);
    sync_panel_controls (self);

    gtk_widget_set_visible (GTK_WIDGET (self->dock_click_action_row),
                            cc_turtle_settings_has_key (self->settings, "dock-click-action"));
    if (cc_turtle_settings_has_key (self->settings, "dock-scroll-workspaces"))
        g_settings_bind (self->settings, "dock-scroll-workspaces",
                         self->dock_scroll_workspaces_row, "active",
                         G_SETTINGS_BIND_DEFAULT);
    else
        gtk_widget_set_visible (GTK_WIDGET (self->dock_scroll_workspaces_row), FALSE);

    if (cc_turtle_settings_has_key (self->settings, "dock-show-apps-button"))
        g_settings_bind (self->settings, "dock-show-apps-button",
                         self->dock_show_apps_button_row, "active",
                         G_SETTINGS_BIND_DEFAULT);
    else
        gtk_widget_set_visible (GTK_WIDGET (self->dock_show_apps_button_row), FALSE);

    if (cc_turtle_settings_has_key (self->settings, "dock-show-trash"))
        g_settings_bind (self->settings, "dock-show-trash",
                         self->dock_show_trash_row, "active",
                         G_SETTINGS_BIND_DEFAULT);
    else
        gtk_widget_set_visible (GTK_WIDGET (self->dock_show_trash_row), FALSE);

    if (cc_turtle_settings_has_key (self->settings, "dock-drop-minimize"))
        g_settings_bind (self->settings, "dock-drop-minimize",
                         self->dock_drop_minimize_switch, "active",
                         G_SETTINGS_BIND_DEFAULT);
    else
        gtk_widget_set_visible (GTK_WIDGET (self->dock_drop_minimize_row), FALSE);

    sync_panel_style (self);

    g_signal_connect_object (self->settings, "changed",
                             G_CALLBACK (on_setting_changed), self, 0);
}
