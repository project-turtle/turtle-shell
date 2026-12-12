/* cc-turtle-pip-page.c
 *
 * Picture-in-Picture development settings (org.gnome.shell.turtle.pip,
 * js/ui/turtle/pip.js in Turtle Shell): toggles for trying out how PiP
 * windows behave. Every row applies live.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-pip-page.h"

#include <glib/gi18n.h>
#include <math.h>

#define PIP_SCHEMA "org.gnome.shell.turtle.pip"

typedef struct {
    const char *value;
    const char *label;
} Choice;

static const Choice OVERVIEW_CHOICES[] = {
    { "corner", N_("Pushed into the Corner") },
    { "float", N_("Float in Place") },
    { "hide", N_("Hidden") },
    { NULL, NULL },
};

static const Choice OVERVIEW_CLICK_CHOICES[] = {
    { "toggle", N_("Bring Back / Push Away") },
    { "close", N_("Close the Overview") },
    { "nothing", N_("Nothing") },
    { NULL, NULL },
};

static const Choice CLICK_FOCUS_CHOICES[] = {
    { "return", N_("Return to Previous Window") },
    { "keep", N_("PiP Keeps Focus") },
    { NULL, NULL },
};

static const Choice DOCK_CHOICES[] = {
    { "dodge", N_("Dock Dodges PiP") },
    { "dock-over", N_("Dock over PiP") },
    { "pip-over", N_("PiP over Dock") },
    { "pip-avoids", N_("PiP Moves Above Dock") },
    { NULL, NULL },
};

static const Choice OTHER_STICKY_CHOICES[] = {
    { "regular", N_("Regular Windows") },
    { "like-pip", N_("Like PiP Windows") },
    { NULL, NULL },
};

/* ---- rows ---------------------------------------------------------------- */

static GtkWidget *
add_switch (GSettings *settings, AdwPreferencesGroup *group,
            const char *key, const char *title, const char *subtitle)
{
    GtkWidget *row = adw_switch_row_new ();

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    if (subtitle != NULL)
        adw_action_row_set_subtitle (ADW_ACTION_ROW (row), subtitle);
    g_settings_bind (settings, key, row, "active", G_SETTINGS_BIND_DEFAULT);
    adw_preferences_group_add (group, row);
    return row;
}

static void
sync_combo (AdwComboRow *row)
{
    GSettings *settings = g_object_get_data (G_OBJECT (row), "pip-settings");
    const char *key = g_object_get_data (G_OBJECT (row), "pip-key");
    const Choice *choices = g_object_get_data (G_OBJECT (row), "pip-choices");
    g_autofree char *value = g_settings_get_string (settings, key);

    for (guint i = 0; choices[i].value != NULL; i++) {
        if (g_strcmp0 (choices[i].value, value) == 0) {
            if (adw_combo_row_get_selected (row) != i)
                adw_combo_row_set_selected (row, i);
            return;
        }
    }
}

static void
on_combo_selected (AdwComboRow *row)
{
    GSettings *settings = g_object_get_data (G_OBJECT (row), "pip-settings");
    const char *key = g_object_get_data (G_OBJECT (row), "pip-key");
    const Choice *choices = g_object_get_data (G_OBJECT (row), "pip-choices");
    guint selected = adw_combo_row_get_selected (row);
    g_autofree char *value = g_settings_get_string (settings, key);

    for (guint i = 0; choices[i].value != NULL; i++) {
        if (i == selected) {
            if (g_strcmp0 (choices[i].value, value) != 0)
                g_settings_set_string (settings, key, choices[i].value);
            return;
        }
    }
}

static void
on_combo_setting_changed (GSettings *settings, const char *key, AdwComboRow *row)
{
    sync_combo (row);
}

static GtkWidget *
add_combo (GSettings *settings, AdwPreferencesGroup *group, const char *key,
           const char *title, const char *subtitle, const Choice *choices)
{
    GtkWidget *row = adw_combo_row_new ();
    g_autoptr(GtkStringList) model = gtk_string_list_new (NULL);
    g_autofree char *signal = g_strdup_printf ("changed::%s", key);

    for (guint i = 0; choices[i].value != NULL; i++)
        gtk_string_list_append (model, _(choices[i].label));

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    if (subtitle != NULL)
        adw_action_row_set_subtitle (ADW_ACTION_ROW (row), subtitle);
    adw_combo_row_set_model (ADW_COMBO_ROW (row), G_LIST_MODEL (model));

    g_object_set_data_full (G_OBJECT (row), "pip-settings", g_object_ref (settings), g_object_unref);
    g_object_set_data_full (G_OBJECT (row), "pip-key", g_strdup (key), g_free);
    g_object_set_data (G_OBJECT (row), "pip-choices", (gpointer) choices);
    sync_combo (ADW_COMBO_ROW (row));

    g_signal_connect (row, "notify::selected", G_CALLBACK (on_combo_selected), NULL);
    g_signal_connect_object (settings, signal, G_CALLBACK (on_combo_setting_changed), row, 0);
    adw_preferences_group_add (group, row);
    return row;
}

static gboolean
int_get_mapping (GValue *value, GVariant *variant, gpointer user_data)
{
    g_value_set_double (value, g_variant_get_int32 (variant));
    return TRUE;
}

static GVariant *
int_set_mapping (const GValue *value, const GVariantType *type, gpointer user_data)
{
    return g_variant_new_int32 ((gint32) round (g_value_get_double (value)));
}

static GtkWidget *
add_scale (GSettings *settings, AdwPreferencesGroup *group, const char *key,
           const char *title, double lower, double upper, double step, int digits)
{
    GtkWidget *row = adw_action_row_new ();
    GtkAdjustment *adjustment = gtk_adjustment_new (lower, lower, upper, step, step * 10, 0);
    GtkWidget *scale = gtk_scale_new (GTK_ORIENTATION_HORIZONTAL, adjustment);

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    gtk_scale_set_digits (GTK_SCALE (scale), digits);
    gtk_scale_set_draw_value (GTK_SCALE (scale), TRUE);
    gtk_scale_set_value_pos (GTK_SCALE (scale), GTK_POS_LEFT);
    gtk_range_set_round_digits (GTK_RANGE (scale), digits);
    gtk_widget_set_size_request (scale, 220, -1);
    gtk_widget_set_valign (scale, GTK_ALIGN_CENTER);
    adw_action_row_add_suffix (ADW_ACTION_ROW (row), scale);

    if (digits == 0)
        g_settings_bind_with_mapping (settings, key, adjustment, "value", G_SETTINGS_BIND_DEFAULT,
                                      int_get_mapping, int_set_mapping, NULL, NULL);
    else
        g_settings_bind (settings, key, adjustment, "value", G_SETTINGS_BIND_DEFAULT);
    adw_preferences_group_add (group, row);
    return row;
}

/* Window titles: one comma-separated line, applied with the row's button. */
static void
sync_titles (AdwEntryRow *row)
{
    GSettings *settings = g_object_get_data (G_OBJECT (row), "pip-settings");
    g_auto(GStrv) titles = g_settings_get_strv (settings, "titles");
    g_autofree char *text = g_strjoinv (", ", titles);

    gtk_editable_set_text (GTK_EDITABLE (row), text);
}

static void
on_titles_apply (AdwEntryRow *row)
{
    GSettings *settings = g_object_get_data (G_OBJECT (row), "pip-settings");
    g_auto(GStrv) parts = g_strsplit (gtk_editable_get_text (GTK_EDITABLE (row)), ",", -1);
    g_autoptr(GStrvBuilder) builder = g_strv_builder_new ();
    g_auto(GStrv) titles = NULL;

    for (guint i = 0; parts[i] != NULL; i++) {
        g_strstrip (parts[i]);
        if (parts[i][0] != '\0')
            g_strv_builder_add (builder, parts[i]);
    }
    titles = g_strv_builder_end (builder);
    g_settings_set_strv (settings, "titles", (const char * const *) titles);
}

static void
on_titles_setting_changed (GSettings *settings, const char *key, AdwEntryRow *row)
{
    sync_titles (row);
}

/* ---- page ---------------------------------------------------------------- */

static void
on_reset_clicked (GSettings *settings)
{
    g_autoptr(GSettingsSchema) schema = NULL;
    g_auto(GStrv) keys = NULL;

    g_object_get (settings, "settings-schema", &schema, NULL);
    keys = g_settings_schema_list_keys (schema);
    for (guint i = 0; keys[i] != NULL; i++)
        g_settings_reset (settings, keys[i]);
}

static AdwPreferencesGroup *
new_group (AdwPreferencesPage *page, const char *title, const char *description)
{
    AdwPreferencesGroup *group = ADW_PREFERENCES_GROUP (adw_preferences_group_new ());

    adw_preferences_group_set_title (group, title);
    if (description != NULL)
        adw_preferences_group_set_description (group, description);
    adw_preferences_page_add (page, group);
    return group;
}

static void
on_pip_row_activated (CcPanel *panel)
{
    g_autoptr(GSettings) settings = g_settings_new (PIP_SCHEMA);
    AdwToolbarView *toolbar = ADW_TOOLBAR_VIEW (adw_toolbar_view_new ());
    AdwPreferencesPage *page = ADW_PREFERENCES_PAGE (adw_preferences_page_new ());
    AdwNavigationPage *nav_page;
    AdwPreferencesGroup *group;
    GtkWidget *reset = gtk_button_new_with_mnemonic (_("_Restore Defaults"));
    GtkWidget *titles;

    adw_toolbar_view_add_top_bar (toolbar, adw_header_bar_new ());
    adw_preferences_page_set_description (page,
        _("Development settings for trying out how picture-in-picture video windows "
          "(Firefox, Chrome) behave. Changes apply right away."));
    adw_toolbar_view_set_content (toolbar, GTK_WIDGET (page));
    nav_page = adw_navigation_page_new (GTK_WIDGET (toolbar), _("Picture-in-Picture"));
    /* The rows hold their own references; keep one for the page too. */
    g_object_set_data_full (G_OBJECT (nav_page), "pip-settings",
                            g_object_ref (settings), g_object_unref);

    group = new_group (page, _("Windows"), NULL);
    gtk_widget_add_css_class (reset, "flat");
    g_signal_connect_swapped (reset, "clicked", G_CALLBACK (on_reset_clicked), settings);
    adw_preferences_group_set_header_suffix (group, reset);
    add_switch (settings, group, "enabled", _("Special PiP Windows"),
                _("Off: PiP windows are ordinary windows"));
    titles = adw_entry_row_new ();
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (titles), _("Window Titles (comma separated)"));
    adw_entry_row_set_show_apply_button (ADW_ENTRY_ROW (titles), TRUE);
    g_object_set_data_full (G_OBJECT (titles), "pip-settings", g_object_ref (settings), g_object_unref);
    sync_titles (ADW_ENTRY_ROW (titles));
    g_signal_connect (titles, "apply", G_CALLBACK (on_titles_apply), NULL);
    g_signal_connect_object (settings, "changed::titles", G_CALLBACK (on_titles_setting_changed), titles, 0);
    adw_preferences_group_add (group, titles);
    add_switch (settings, group, "always-on-top", _("Always on Top"), NULL);
    add_switch (settings, group, "all-workspaces", _("On Every Workspace"),
                _("Stays on every workspace of its monitor"));
    add_combo (settings, group, "other-sticky", _("Other Windows on All Workspaces"),
               _("Windows you put on all workspaces yourself"), OTHER_STICKY_CHOICES);

    group = new_group (page, _("Focus"), NULL);
    add_switch (settings, group, "focus-guard", _("Only Focus When Clicked"),
                _("When a PiP would get the focus otherwise (it opened, a window closed), "
                  "the last window used keeps it"));
    add_combo (settings, group, "click-focus", _("After Clicking a PiP"),
               _("Return: keep typing where you were. Keep: Space, arrows and M work in the PiP"),
               CLICK_FOCUS_CHOICES);
    add_switch (settings, group, "hide-from-switcher", _("Hide from Super+Tab"), NULL);
    add_switch (settings, group, "skip-on-app-activate", _("Skip When Activating the App"),
                _("Clicking the browser in the dock or Spotlight goes to its other windows"));

    group = new_group (page, _("Overview"), NULL);
    add_combo (settings, group, "overview", _("In the Overview"), NULL, OVERVIEW_CHOICES);
    add_scale (settings, group, "overview-corner-scale", _("Corner Size"), 0.1, 1.0, 0.05, 2);
    add_scale (settings, group, "overview-corner-margin", _("Corner Margin"), 0, 200, 1, 0);
    add_combo (settings, group, "overview-click", _("Clicking It"), NULL, OVERVIEW_CLICK_CHOICES);

    group = new_group (page, _("Dock &amp; Workspaces"), NULL);
    add_combo (settings, group, "dock", _("PiP and the Dock"), NULL, DOCK_CHOICES);
    add_switch (settings, group, "hide-from-dock", _("Hide from the Dock"),
                _("No dot for it, not in the window picker"));
    add_switch (settings, group, "drop-strip", _("Workspace Strip When Dragged"),
                _("Dragging it over the workspace indicator drops the workspace strip"));

    cc_panel_push_subpage (panel, nav_page);
}

AdwPreferencesGroup *
cc_turtle_pip_group_new (CcPanel *panel)
{
    GSettingsSchemaSource *source = g_settings_schema_source_get_default ();
    g_autoptr(GSettingsSchema) schema = NULL;
    AdwPreferencesGroup *group;
    GtkWidget *row;
    GtkWidget *arrow;

    if (source != NULL)
        schema = g_settings_schema_source_lookup (source, PIP_SCHEMA, TRUE);
    if (schema == NULL)
        return NULL;

    group = ADW_PREFERENCES_GROUP (adw_preferences_group_new ());
    row = adw_action_row_new ();
    arrow = gtk_image_new_from_icon_name ("go-next-symbolic");
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), _("Picture-in-Picture"));
    adw_action_row_set_subtitle (ADW_ACTION_ROW (row),
                                 _("Development settings for floating video windows"));
    gtk_list_box_row_set_activatable (GTK_LIST_BOX_ROW (row), TRUE);
    gtk_widget_add_css_class (arrow, "dim-label");
    adw_action_row_add_suffix (ADW_ACTION_ROW (row), arrow);
    g_signal_connect_object (row, "activated", G_CALLBACK (on_pip_row_activated),
                             panel, G_CONNECT_SWAPPED);
    adw_preferences_group_add (group, row);
    return group;
}
