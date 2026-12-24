/* cc-turtle-workspaces-panel.c
 *
 * Workspaces panel (id "workspaces"): a hub with two subpages — Switching
 * (Animation: Slide / Fade / Wipe; Motion: Slide Wallpaper [only with
 * Slide], Quick Workspace Scroll; Seam: enable switch,
 * width, color style, tone, and link to Appearance → Shell Appearance →
 * Workspace Seam) and App Switcher (All Workspaces / Current Workspace).
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-workspaces-panel.h"
#include "cc-turtle-choice-row.h"
#include "cc-turtle-resources.h"
#include "cc-turtle-rows.h"
#include "shell/cc-window.h"

#include "cc-illustrated-row.h"
#include "cc-list-row.h"

#include <glib/gi18n.h>

#define TURTLE_SCHEMA "org.gnome.shell.turtle"
#define TINT_SCHEMA "org.gnome.shell.turtle.tint"
#define ASSETS "/org/gnome/control-center/turtle/assets/"

static const char *const SEAM_STYLE_LABELS[] = { N_("Black"), N_("Wallpaper Tint"), NULL };
static const char *const SEAM_STYLE_SUBTITLES[] = {
    N_("A black bar"),
    N_("A bar in your wallpaper color"),
    NULL,
};

/* workspace-switch-style, in the order of the pictures. */
static const char *const SWITCH_STYLES[] = { "slide", "fade", "wipe" };

struct _CcTurtleWorkspacesPanel {
    CcPanel parent_instance;

    GSettings *settings;
    GSettings *tint_settings;
    GSettings *app_switcher_settings;
    GSettings *wm_keybindings_settings;

    AdwPreferencesPage *page;
    CcListRow *switching_nav_row;
    CcListRow *app_switcher_nav_row;

    AdwPreferencesGroup *switch_style_group;
    CcTurtleChoiceRow *switch_style_row;
    CcIllustratedRow *wallpaper_slide_row;
    GtkSwitch *wallpaper_slide_switch;
    AdwSwitchRow *quick_workspace_scroll_row;

    AdwPreferencesGroup *seam_group;
    AdwSwitchRow *seam_switch_row;
    GtkWidget *seam_width_row;
    GtkWidget *seam_style_row;
    GtkWidget *seam_tone_row;
    GtkWidget *seam_advanced_row;

    AdwPreferencesGroup *app_switcher_group;
    CcTurtleChoiceRow *app_switcher_row;
};

CC_PANEL_REGISTER (CcTurtleWorkspacesPanel, cc_turtle_workspaces_panel)

/* ---- Animation ---------------------------------------------------------- */

static gboolean
switch_style_get_mapping (GValue *value, GVariant *variant, gpointer data)
{
    const char *style = g_variant_get_string (variant, NULL);

    for (guint i = 0; i < G_N_ELEMENTS (SWITCH_STYLES); i++) {
        if (g_strcmp0 (style, SWITCH_STYLES[i]) == 0) {
            g_value_set_uint (value, i);
            return TRUE;
        }
    }
    return FALSE;
}

static GVariant *
switch_style_set_mapping (const GValue *value, const GVariantType *type, gpointer data)
{
    guint selected = g_value_get_uint (value);

    if (selected >= G_N_ELEMENTS (SWITCH_STYLES))
        return NULL;
    return g_variant_new_string (SWITCH_STYLES[selected]);
}

/* The wallpaper only slides along with sliding windows. */
static void
sync_wallpaper_slide_visible (CcTurtleWorkspacesPanel *self)
{
    gboolean slides = TRUE;

    if (cc_turtle_settings_has_key (self->settings, "workspace-switch-style")) {
        g_autofree char *style = g_settings_get_string (self->settings, "workspace-switch-style");
        slides = g_strcmp0 (style, "slide") == 0;
    }
    gtk_widget_set_visible (GTK_WIDGET (self->wallpaper_slide_row),
                            slides && cc_turtle_settings_has_key (self->settings, "wallpaper-slide"));
}

static void
setup_switch_style (CcTurtleWorkspacesPanel *self)
{
    /* Hidden with an older Turtle Shell. */
    if (!cc_turtle_settings_has_key (self->settings, "workspace-switch-style"))
        return;

    cc_turtle_choice_row_add_option (self->switch_style_row, _("S_lide"),
                                     _("Move windows sideways across the screen"), ASSETS "switch-slide@2x.webm");
    cc_turtle_choice_row_add_option (self->switch_style_row, _("_Fade"),
                                     _("Blend workspaces while windows stay still"), ASSETS "switch-fade@2x.webm");
    cc_turtle_choice_row_add_option (self->switch_style_row, _("Wi_pe"),
                                     _("Sweep an edge across while windows stay still"), ASSETS "switch-wipe@2x.webm");
    g_settings_bind_with_mapping (self->settings, "workspace-switch-style",
                                  self->switch_style_row, "selected", G_SETTINGS_BIND_DEFAULT,
                                  switch_style_get_mapping, switch_style_set_mapping, NULL, NULL);
    g_signal_connect_object (self->settings, "changed::workspace-switch-style",
                             G_CALLBACK (sync_wallpaper_slide_visible), self, G_CONNECT_SWAPPED);
    gtk_widget_set_visible (GTK_WIDGET (self->switch_style_group), TRUE);
}

/* ---- Seam --------------------------------------------------------------- */

static void
sync_seam_rows (CcTurtleWorkspacesPanel *self)
{
    gboolean enabled = g_settings_get_boolean (self->settings, "seam");
    gboolean tinted = self->tint_settings != NULL &&
                      cc_turtle_settings_has_key (self->tint_settings, "seam-tint") &&
                      g_settings_get_boolean (self->tint_settings, "seam-tint");

    if (self->seam_width_row != NULL)
        gtk_widget_set_visible (self->seam_width_row, enabled);
    if (self->seam_style_row != NULL)
        gtk_widget_set_visible (self->seam_style_row, enabled);
    if (self->seam_tone_row != NULL)
        gtk_widget_set_visible (self->seam_tone_row, enabled && tinted);
    if (self->seam_advanced_row != NULL)
        gtk_widget_set_visible (self->seam_advanced_row, enabled);
}

static void
on_seam_advanced_activated (CcTurtleWorkspacesPanel *self)
{
    GtkRoot *root = gtk_widget_get_root (GTK_WIDGET (self));
    g_autoptr(GError) error = NULL;
    GVariantBuilder builder;

    if (!CC_IS_WINDOW (root))
        return;

    g_variant_builder_init (&builder, G_VARIANT_TYPE ("av"));
    g_variant_builder_add (&builder, "v", g_variant_new_string ("shell-advanced"));
    g_variant_builder_add (&builder, "v", g_variant_new_string ("seam"));
    if (!cc_window_set_active_panel_from_id (CC_WINDOW (root), "background",
                                             g_variant_builder_end (&builder), &error))
        g_warning ("Failed to open Appearance: %s", error->message);
}

static void
setup_seam (CcTurtleWorkspacesPanel *self)
{
    if (!cc_turtle_settings_has_key (self->settings, "seam") ||
        !cc_turtle_settings_has_key (self->settings, "seam-width")) {
        gtk_widget_set_visible (GTK_WIDGET (self->seam_group), FALSE);
        return;
    }

    g_settings_bind (self->settings, "seam", self->seam_switch_row, "active", G_SETTINGS_BIND_DEFAULT);

    /* The width stays here; its color is shared with Appearance. */
    self->seam_width_row = cc_turtle_scale_row_new (self->settings, "seam-width", _("Seam _Width"), NULL,
                                                    0, 400, 5, CC_TURTLE_UNIT_PX);
    adw_preferences_group_add (self->seam_group, self->seam_width_row);

    if (cc_turtle_settings_has_key (self->tint_settings, "seam-tone")) {
        g_autoptr(GPtrArray) labels = g_ptr_array_new ();
        g_autoptr(GPtrArray) subtitles = g_ptr_array_new ();

        for (guint i = 0; SEAM_STYLE_LABELS[i] != NULL; i++) {
            g_ptr_array_add (labels, (gpointer) _(SEAM_STYLE_LABELS[i]));
            g_ptr_array_add (subtitles, (gpointer) _(SEAM_STYLE_SUBTITLES[i]));
        }
        g_ptr_array_add (labels, NULL);
        g_ptr_array_add (subtitles, NULL);

        self->seam_style_row = cc_turtle_toggle_row_new (self->tint_settings, "seam-tint", _("_Style"), NULL,
                                                         (const char *const *) labels->pdata,
                                                         (const char *const *) subtitles->pdata);
        adw_preferences_group_add (self->seam_group, self->seam_style_row);

        self->seam_tone_row = cc_turtle_scale_row_new (self->tint_settings, "seam-tone", _("_Tone"),
                                                       _("Lower is darker"), 0, 30, 1, CC_TURTLE_UNIT_NONE);
        adw_preferences_group_add (self->seam_group, self->seam_tone_row);

        self->seam_advanced_row = cc_turtle_nav_row_new (_("_Advanced"), _("Tune the seam color in Appearance"),
                                                         _("Appearance"));
        g_signal_connect_object (self->seam_advanced_row, "activated", G_CALLBACK (on_seam_advanced_activated),
                                 self, G_CONNECT_SWAPPED);
        adw_preferences_group_add (self->seam_group, self->seam_advanced_row);

        g_signal_connect_object (self->tint_settings, "changed::seam-tint",
                                 G_CALLBACK (sync_seam_rows), self, G_CONNECT_SWAPPED);
    }

    g_signal_connect_object (self->settings, "changed::seam",
                             G_CALLBACK (sync_seam_rows), self, G_CONNECT_SWAPPED);
    sync_seam_rows (self);
}

/* ---- App Switcher ------------------------------------------------------- */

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
sync_app_switcher_label (CcTurtleWorkspacesPanel *self)
{
    gboolean current_only = g_settings_get_boolean (self->app_switcher_settings, "current-workspace-only");

    cc_list_row_set_secondary_label (self->app_switcher_nav_row,
                                     current_only ? _("Current Workspace") : _("All Workspaces"));
}

static void
sync_app_switcher_description (CcTurtleWorkspacesPanel *self)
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

static void
setup_app_switcher (CcTurtleWorkspacesPanel *self)
{
    cc_turtle_choice_row_add_option (self->app_switcher_row, _("_All Workspaces"),
                                     _("Every open app"), ASSETS "switcher-all@2x.webm");
    cc_turtle_choice_row_add_option (self->app_switcher_row, _("_Current Workspace"),
                                     _("Only apps on this workspace"), ASSETS "switcher-current@2x.webm");
    self->app_switcher_settings = g_settings_new ("org.gnome.shell.app-switcher");
    g_settings_bind_with_mapping (self->app_switcher_settings, "current-workspace-only",
                                  self->app_switcher_row, "selected", G_SETTINGS_BIND_DEFAULT,
                                  app_switcher_get_mapping, app_switcher_set_mapping, NULL, NULL);
    g_signal_connect_object (self->app_switcher_settings, "changed::current-workspace-only",
                             G_CALLBACK (sync_app_switcher_label), self, G_CONNECT_SWAPPED);
    sync_app_switcher_label (self);

    self->wm_keybindings_settings = g_settings_new ("org.gnome.desktop.wm.keybindings");
    g_signal_connect_object (self->wm_keybindings_settings, "changed::switch-applications",
                             G_CALLBACK (sync_app_switcher_description), self, G_CONNECT_SWAPPED);
    sync_app_switcher_description (self);
}

/* ---- Panel -------------------------------------------------------------- */

static void
cc_turtle_workspaces_panel_finalize (GObject *object)
{
    CcTurtleWorkspacesPanel *self = CC_TURTLE_WORKSPACES_PANEL (object);

    g_clear_object (&self->settings);
    g_clear_object (&self->tint_settings);
    g_clear_object (&self->app_switcher_settings);
    g_clear_object (&self->wm_keybindings_settings);

    G_OBJECT_CLASS (cc_turtle_workspaces_panel_parent_class)->finalize (object);
}

static void
cc_turtle_workspaces_panel_class_init (CcTurtleWorkspacesPanelClass *klass)
{
    GObjectClass *object_class = G_OBJECT_CLASS (klass);
    GtkWidgetClass *widget_class = GTK_WIDGET_CLASS (klass);

    object_class->finalize = cc_turtle_workspaces_panel_finalize;

    g_type_ensure (CC_TYPE_TURTLE_CHOICE_ROW);
    g_type_ensure (CC_TYPE_ILLUSTRATED_ROW);
    g_type_ensure (CC_TYPE_LIST_ROW);

    gtk_widget_class_set_template_from_resource (widget_class,
                                                 "/org/gnome/control-center/turtle/cc-turtle-workspaces-panel.ui");

    gtk_widget_class_bind_template_child (widget_class, CcTurtleWorkspacesPanel, page);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWorkspacesPanel, switching_nav_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWorkspacesPanel, app_switcher_nav_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWorkspacesPanel, switch_style_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWorkspacesPanel, switch_style_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWorkspacesPanel, wallpaper_slide_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWorkspacesPanel, wallpaper_slide_switch);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWorkspacesPanel, quick_workspace_scroll_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWorkspacesPanel, seam_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWorkspacesPanel, seam_switch_row);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWorkspacesPanel, app_switcher_group);
    gtk_widget_class_bind_template_child (widget_class, CcTurtleWorkspacesPanel, app_switcher_row);
}

static void
cc_turtle_workspaces_panel_init (CcTurtleWorkspacesPanel *self)
{
    g_resources_register (cc_turtle_get_resource ());
    gtk_widget_init_template (GTK_WIDGET (self));

    self->settings = cc_turtle_settings_new_if_installed (TURTLE_SCHEMA);
    self->tint_settings = cc_turtle_settings_new_if_installed (TINT_SCHEMA);

    if (self->settings != NULL) {
        if (cc_turtle_settings_has_key (self->settings, "wallpaper-slide"))
            g_settings_bind (self->settings, "wallpaper-slide",
                             self->wallpaper_slide_switch, "active", G_SETTINGS_BIND_DEFAULT);
        setup_switch_style (self);
        sync_wallpaper_slide_visible (self);

        setup_seam (self);

        if (cc_turtle_settings_has_key (self->settings, "quick-workspace-scroll"))
            g_settings_bind (self->settings, "quick-workspace-scroll",
                             self->quick_workspace_scroll_row, "active", G_SETTINGS_BIND_DEFAULT);
        else
            gtk_widget_set_visible (GTK_WIDGET (self->quick_workspace_scroll_row), FALSE);

        gtk_widget_set_visible (GTK_WIDGET (self->switching_nav_row), TRUE);
    }

    setup_app_switcher (self);
}
