/* cc-turtle-rows.c
 *
 * Small row builders shared by Turtle Settings pages; see cc-turtle-rows.h.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-rows.h"

#include <glib/gi18n.h>
#include <math.h>

gboolean
cc_turtle_settings_has_key (GSettings *settings, const char *key)
{
    g_autoptr(GSettingsSchema) schema = NULL;

    if (settings == NULL)
        return FALSE;
    g_object_get (settings, "settings-schema", &schema, NULL);
    return schema != NULL && g_settings_schema_has_key (schema, key);
}

GSettings *
cc_turtle_settings_new_if_installed (const char *schema_id)
{
    GSettingsSchemaSource *source = g_settings_schema_source_get_default ();
    g_autoptr(GSettingsSchema) schema = NULL;

    if (source != NULL)
        schema = g_settings_schema_source_lookup (source, schema_id, TRUE);
    return schema != NULL ? g_settings_new (schema_id) : NULL;
}

/* ---- sliders ------------------------------------------------------------- */

static char *
format_value (GtkScale *scale, double value, gpointer data)
{
    switch (GPOINTER_TO_INT (data)) {
    case CC_TURTLE_UNIT_PERCENT:
        /* Translators: a percentage, e.g. "80%". */
        return g_strdup_printf (_("%.0f%%"), round (value * 100));
    case CC_TURTLE_UNIT_PX:
        /* Translators: a size in pixels, e.g. "30 px". */
        return g_strdup_printf (_("%.0f px"), round (value));
    case CC_TURTLE_UNIT_MS:
        /* Translators: a duration in milliseconds, e.g. "600 ms". */
        return g_strdup_printf (_("%.0f ms"), round (value));
    default:
        return g_strdup_printf ("%.0f", round (value));
    }
}

void
cc_turtle_scale_ignore_scroll (GtkWidget *scale)
{
    g_autoptr(GListModel) controllers = gtk_widget_observe_controllers (scale);

    for (guint i = 0; i < g_list_model_get_n_items (controllers); i++) {
        g_autoptr(GtkEventController) controller = g_list_model_get_item (controllers, i);

        if (GTK_IS_EVENT_CONTROLLER_SCROLL (controller))
            gtk_event_controller_set_propagation_phase (controller, GTK_PHASE_NONE);
    }
}

/* Dragging or clicking the scale lands on a multiple of its step. */
static gboolean
on_snapped_change_value (GtkRange *range, GtkScrollType scroll, double value, gpointer data)
{
    GtkAdjustment *adjustment = gtk_range_get_adjustment (range);
    double step = gtk_adjustment_get_step_increment (adjustment);
    double lower = gtk_adjustment_get_lower (adjustment);

    if (step > 0)
        value = lower + round ((value - lower) / step) * step;
    gtk_range_set_value (range, CLAMP (value, lower, gtk_adjustment_get_upper (adjustment)));
    return TRUE;
}

static gboolean
int_get_mapping (GValue *value, GVariant *variant, gpointer data)
{
    g_value_set_double (value, g_variant_get_int32 (variant));
    return TRUE;
}

static GVariant *
int_set_mapping (const GValue *value, const GVariantType *type, gpointer data)
{
    return g_variant_new_int32 ((gint32) round (g_value_get_double (value)));
}

static gboolean
key_is_int (GSettings *settings, const char *key)
{
    g_autoptr(GSettingsSchema) schema = NULL;
    g_autoptr(GSettingsSchemaKey) schema_key = NULL;

    g_object_get (settings, "settings-schema", &schema, NULL);
    schema_key = g_settings_schema_get_key (schema, key);
    return g_variant_type_equal (g_settings_schema_key_get_value_type (schema_key),
                                 G_VARIANT_TYPE_INT32);
}

GtkWidget *
cc_turtle_scale_row_new (GSettings  *settings,
                         const char *key,
                         const char *title,
                         const char *subtitle,
                         double      lower,
                         double      upper,
                         double      step,
                         CcTurtleUnit unit)
{
    GtkWidget *row = adw_action_row_new ();
    GtkAdjustment *adjustment = gtk_adjustment_new (lower, lower, upper, step, step * 10, 0);
    GtkWidget *scale = gtk_scale_new (GTK_ORIENTATION_HORIZONTAL, adjustment);
    int digits = step < 1 ? (int) ceil (-log10 (step) - 1e-9) : 0;

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    adw_preferences_row_set_use_underline (ADW_PREFERENCES_ROW (row), TRUE);
    if (subtitle != NULL)
        adw_action_row_set_subtitle (ADW_ACTION_ROW (row), subtitle);

    gtk_scale_set_digits (GTK_SCALE (scale), digits);
    gtk_scale_set_draw_value (GTK_SCALE (scale), TRUE);
    gtk_scale_set_value_pos (GTK_SCALE (scale), GTK_POS_LEFT);
    gtk_scale_set_format_value_func (GTK_SCALE (scale), format_value, GINT_TO_POINTER (unit), NULL);
    gtk_range_set_round_digits (GTK_RANGE (scale), digits);
    g_signal_connect (scale, "change-value", G_CALLBACK (on_snapped_change_value), NULL);
    cc_turtle_scale_ignore_scroll (scale);
    gtk_widget_set_size_request (scale, 220, -1);
    gtk_widget_set_valign (scale, GTK_ALIGN_CENTER);
    /* Tabular numerals, so the value doesn't jiggle while dragging. */
    gtk_widget_add_css_class (scale, "numeric");
    gtk_accessible_update_property (GTK_ACCESSIBLE (scale), GTK_ACCESSIBLE_PROPERTY_LABEL, title, -1);
    adw_action_row_add_suffix (ADW_ACTION_ROW (row), scale);
    adw_action_row_set_activatable_widget (ADW_ACTION_ROW (row), scale);

    if (key_is_int (settings, key))
        g_settings_bind_with_mapping (settings, key, adjustment, "value", G_SETTINGS_BIND_DEFAULT,
                                      int_get_mapping, int_set_mapping, NULL, NULL);
    else
        g_settings_bind (settings, key, adjustment, "value", G_SETTINGS_BIND_DEFAULT);
    return row;
}

/* ---- segmented choices --------------------------------------------------- */

typedef struct {
    GSettings *settings;
    char *key;
    GStrv values;    /* NULL for a boolean key */
    GStrv subtitles; /* may be NULL */
    AdwActionRow *row;
    AdwToggleGroup *toggles;
    gboolean syncing;
} ToggleRow;

static void
toggle_row_free (gpointer data)
{
    ToggleRow *t = data;

    g_signal_handlers_disconnect_by_data (t->settings, t);
    g_object_unref (t->settings);
    g_free (t->key);
    g_strfreev (t->values);
    g_strfreev (t->subtitles);
    g_free (t);
}

static guint
toggle_row_current (ToggleRow *t)
{
    g_autofree char *value = NULL;

    if (t->values == NULL)
        return g_settings_get_boolean (t->settings, t->key) ? 1 : 0;
    value = g_settings_get_string (t->settings, t->key);
    for (guint i = 0; t->values[i] != NULL; i++) {
        if (g_strcmp0 (t->values[i], value) == 0)
            return i;
    }
    return 0;
}

static void
toggle_row_sync (ToggleRow *t)
{
    guint selected = toggle_row_current (t);

    t->syncing = TRUE;
    adw_toggle_group_set_active (t->toggles, selected);
    t->syncing = FALSE;
    if (t->subtitles != NULL && selected < g_strv_length (t->subtitles))
        adw_action_row_set_subtitle (t->row, t->subtitles[selected]);
}

static void
on_toggle_row_setting_changed (GSettings *settings, const char *key, ToggleRow *t)
{
    toggle_row_sync (t);
}

static void
on_toggle_row_active (ToggleRow *t)
{
    guint selected;

    if (t->syncing)
        return;
    selected = adw_toggle_group_get_active (t->toggles);
    if (selected == GTK_INVALID_LIST_POSITION)
        return;
    if (t->values == NULL)
        g_settings_set_boolean (t->settings, t->key, selected == 1);
    else if (selected < g_strv_length (t->values))
        g_settings_set_string (t->settings, t->key, t->values[selected]);
    toggle_row_sync (t);
}

GtkWidget *
cc_turtle_toggle_row_new (GSettings         *settings,
                          const char        *key,
                          const char        *title,
                          const char *const *values,
                          const char *const *labels,
                          const char *const *subtitles)
{
    ToggleRow *t = g_new0 (ToggleRow, 1);
    g_autofree char *signal = g_strdup_printf ("changed::%s", key);

    t->settings = g_object_ref (settings);
    t->key = g_strdup (key);
    t->values = values != NULL ? g_strdupv ((GStrv) values) : NULL;
    t->subtitles = subtitles != NULL ? g_strdupv ((GStrv) subtitles) : NULL;
    t->row = ADW_ACTION_ROW (adw_action_row_new ());
    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (t->row), title);
    adw_preferences_row_set_use_underline (ADW_PREFERENCES_ROW (t->row), TRUE);

    t->toggles = ADW_TOGGLE_GROUP (adw_toggle_group_new ());
    gtk_widget_set_valign (GTK_WIDGET (t->toggles), GTK_ALIGN_CENTER);
    adw_toggle_group_set_homogeneous (t->toggles, TRUE);
    adw_toggle_group_set_can_shrink (t->toggles, FALSE);
    for (guint i = 0; labels[i] != NULL; i++) {
        AdwToggle *toggle = adw_toggle_new ();

        adw_toggle_set_label (toggle, labels[i]);
        adw_toggle_set_use_underline (toggle, TRUE);
        adw_toggle_group_add (t->toggles, toggle);
    }
    gtk_accessible_update_property (GTK_ACCESSIBLE (t->toggles), GTK_ACCESSIBLE_PROPERTY_LABEL, title, -1);
    adw_action_row_add_suffix (t->row, GTK_WIDGET (t->toggles));

    g_object_set_data_full (G_OBJECT (t->row), "turtle-toggle-row", t, toggle_row_free);
    toggle_row_sync (t);
    g_signal_connect_swapped (t->toggles, "notify::active", G_CALLBACK (on_toggle_row_active), t);
    g_signal_connect (t->settings, signal, G_CALLBACK (on_toggle_row_setting_changed), t);
    return GTK_WIDGET (t->row);
}

/* ---- switches, expanders and navigation rows ---------------------------- */

GtkWidget *
cc_turtle_switch_row_new (GSettings  *settings,
                          const char *key,
                          const char *title,
                          const char *subtitle)
{
    GtkWidget *row = adw_switch_row_new ();

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    adw_preferences_row_set_use_underline (ADW_PREFERENCES_ROW (row), TRUE);
    if (subtitle != NULL)
        adw_action_row_set_subtitle (ADW_ACTION_ROW (row), subtitle);
    g_settings_bind (settings, key, row, "active", G_SETTINGS_BIND_DEFAULT);
    return row;
}

GtkWidget *
cc_turtle_expander_row_new (GSettings  *settings,
                            const char *key,
                            const char *title,
                            const char *subtitle)
{
    GtkWidget *row = adw_expander_row_new ();

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    adw_preferences_row_set_use_underline (ADW_PREFERENCES_ROW (row), TRUE);
    if (subtitle != NULL)
        adw_expander_row_set_subtitle (ADW_EXPANDER_ROW (row), subtitle);
    adw_expander_row_set_show_enable_switch (ADW_EXPANDER_ROW (row), TRUE);
    g_settings_bind (settings, key, row, "enable-expansion", G_SETTINGS_BIND_DEFAULT);
    adw_expander_row_set_expanded (ADW_EXPANDER_ROW (row), FALSE);
    return row;
}

GtkWidget *
cc_turtle_nav_row_new (const char *title,
                       const char *subtitle,
                       const char *destination)
{
    GtkWidget *row = adw_action_row_new ();
    GtkWidget *arrow = gtk_image_new_from_icon_name ("go-next-symbolic");

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), title);
    adw_preferences_row_set_use_underline (ADW_PREFERENCES_ROW (row), TRUE);
    if (subtitle != NULL)
        adw_action_row_set_subtitle (ADW_ACTION_ROW (row), subtitle);
    gtk_list_box_row_set_activatable (GTK_LIST_BOX_ROW (row), TRUE);
    if (destination != NULL) {
        GtkWidget *label = gtk_label_new (destination);

        gtk_widget_add_css_class (label, "dim-label");
        adw_action_row_add_suffix (ADW_ACTION_ROW (row), label);
    }
    gtk_widget_add_css_class (arrow, "dim-label");
    adw_action_row_add_suffix (ADW_ACTION_ROW (row), arrow);
    return row;
}

/* ---- scoped Restore Defaults -------------------------------------------- */

typedef struct {
    GSettings *settings;
    GStrv keys;
} RestoreKeys;

static void
restore_keys_free (gpointer data)
{
    RestoreKeys *r = data;

    g_object_unref (r->settings);
    g_strfreev (r->keys);
    g_free (r);
}

static void
on_restore_defaults_clicked (GtkButton *button, gpointer data)
{
    GPtrArray *sets = g_object_get_data (G_OBJECT (button), "turtle-restore-keys");

    for (guint i = 0; sets != NULL && i < sets->len; i++) {
        RestoreKeys *r = g_ptr_array_index (sets, i);

        for (guint k = 0; r->keys[k] != NULL; k++) {
            if (cc_turtle_settings_has_key (r->settings, r->keys[k]))
                g_settings_reset (r->settings, r->keys[k]);
        }
    }
}

void
cc_turtle_group_add_restore_defaults (AdwPreferencesGroup *group,
                                      GSettings           *settings,
                                      const char *const   *keys)
{
    GtkWidget *button = g_object_get_data (G_OBJECT (group), "turtle-restore-button");
    GPtrArray *sets;
    RestoreKeys *r;

    if (settings == NULL)
        return;

    if (button == NULL) {
        button = gtk_button_new_with_mnemonic (_("_Restore Defaults"));
        gtk_widget_add_css_class (button, "flat");
        gtk_widget_set_valign (button, GTK_ALIGN_CENTER);
        sets = g_ptr_array_new_with_free_func (restore_keys_free);
        g_object_set_data_full (G_OBJECT (button), "turtle-restore-keys", sets,
                                (GDestroyNotify) g_ptr_array_unref);
        g_signal_connect (button, "clicked", G_CALLBACK (on_restore_defaults_clicked), NULL);
        adw_preferences_group_set_header_suffix (group, button);
        g_object_set_data (G_OBJECT (group), "turtle-restore-button", button);
    }

    sets = g_object_get_data (G_OBJECT (button), "turtle-restore-keys");
    r = g_new0 (RestoreKeys, 1);
    r->settings = g_object_ref (settings);
    r->keys = g_strdupv ((GStrv) keys);
    g_ptr_array_add (sets, r);
}

/* ---- groups and subpages ------------------------------------------------- */

AdwPreferencesGroup *
cc_turtle_group_new (AdwPreferencesPage *page,
                     const char         *title,
                     const char         *description)
{
    AdwPreferencesGroup *group = ADW_PREFERENCES_GROUP (adw_preferences_group_new ());

    if (title != NULL)
        adw_preferences_group_set_title (group, title);
    if (description != NULL)
        adw_preferences_group_set_description (group, description);
    adw_preferences_page_add (page, group);
    return group;
}

AdwNavigationPage *
cc_turtle_subpage_new (const char          *title,
                       AdwPreferencesPage **page)
{
    AdwToolbarView *toolbar = ADW_TOOLBAR_VIEW (adw_toolbar_view_new ());

    *page = ADW_PREFERENCES_PAGE (adw_preferences_page_new ());
    adw_toolbar_view_add_top_bar (toolbar, adw_header_bar_new ());
    adw_toolbar_view_set_content (toolbar, GTK_WIDGET (*page));
    return adw_navigation_page_new (GTK_WIDGET (toolbar), title);
}

static GtkWidget *
first_focusable_row (GtkWidget *widget)
{
    for (GtkWidget *child = gtk_widget_get_first_child (widget);
         child != NULL;
         child = gtk_widget_get_next_sibling (child)) {
        GtkWidget *found;

        if (!gtk_widget_get_visible (child))
            continue;
        if (GTK_IS_LIST_BOX_ROW (child) && gtk_widget_get_focusable (child))
            return child;
        found = first_focusable_row (child);
        if (found != NULL)
            return found;
    }
    return NULL;
}

/* Scrolls `group` to the top of its page, then focuses its first row. */
static gboolean
focus_group_idle (gpointer data)
{
    GtkWidget *group = data;
    GtkWidget *scrolled = gtk_widget_get_ancestor (group, GTK_TYPE_SCROLLED_WINDOW);
    GtkWidget *row = first_focusable_row (group);

    if (row != NULL)
        gtk_widget_grab_focus (row);
    if (scrolled != NULL) {
        GtkWidget *content = gtk_scrolled_window_get_child (GTK_SCROLLED_WINDOW (scrolled));
        GtkAdjustment *vadjustment = gtk_scrolled_window_get_vadjustment (GTK_SCROLLED_WINDOW (scrolled));
        graphene_point_t point;

        if (content != NULL &&
            gtk_widget_compute_point (group, content, &GRAPHENE_POINT_INIT (0, 0), &point))
            gtk_adjustment_set_value (vadjustment,
                                      gtk_adjustment_get_value (vadjustment) + point.y - 12);
    }
    return G_SOURCE_REMOVE;
}

static void
on_subpage_shown (AdwNavigationPage *nav_page, AdwPreferencesGroup *group)
{
    g_signal_handlers_disconnect_by_func (nav_page, on_subpage_shown, group);
    g_idle_add_full (G_PRIORITY_LOW, focus_group_idle, g_object_ref (group), g_object_unref);
}

void
cc_turtle_focus_group_when_shown (AdwNavigationPage   *nav_page,
                                  AdwPreferencesGroup *group)
{
    g_signal_connect_object (nav_page, "shown", G_CALLBACK (on_subpage_shown), group, 0);
}
