/* cc-turtle-button-layout.c
 *
 * Windows → Title Bar Buttons: where the minimize, maximize and close
 * buttons go (org.gnome.desktop.wm.preferences button-layout, read by GTK,
 * libadwaita and Mutter's own title bars). A small title bar shows them left
 * and right of the title, with the hidden ones in a row below. Drag a button
 * to another place (its spot among the buttons there follows the drop), or
 * click it for a menu that moves it to the other side or hides it (added
 * last on that side, so a few clicks build any order).
 *
 * Other names in the setting (appmenu, icon, menu, spacer) stay on their
 * side: on the left after the buttons, on the right before them, so the
 * buttons keep the window's corners.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-turtle-button-layout.h"

#include <glib/gi18n.h>

typedef enum {
    SIDE_LEFT,
    SIDE_RIGHT,
    SIDE_HIDDEN,
    N_SIDE_ZONES,
} Side;

static const char *const SIDE_NAMES[] = { "left", "right", "hidden" };

static const struct {
    const char *name;
    const char *icon;
    const char *label;
} BUTTONS[] = {
    { "minimize", "window-minimize-symbolic", N_("Minimize") },
    { "maximize", "window-maximize-symbolic", N_("Maximize") },
    { "close", "window-close-symbolic", N_("Close") },
};

static const char CSS[] =
    ".turtle-button-layout { padding: 6px; }\n"
    ".turtle-title-bar-preview { min-height: 46px; padding: 0 9px; border-radius: 9px;"
    "  background-color: alpha(currentColor, 0.06); }\n"
    ".turtle-hidden-buttons { min-height: 34px; padding: 0 9px; border-radius: 9px; }\n"
    ".turtle-title-bar-preview:drop(active), .turtle-hidden-buttons:drop(active) {"
    "  box-shadow: inset 0 0 0 2px var(--accent-bg-color); }\n"
    "menubutton.turtle-window-control > button { min-width: 0; min-height: 0; padding: 2px;"
    "  background: none; box-shadow: none; border-radius: 9999px; }\n"
    "menubutton.turtle-window-control image { padding: 4px; border-radius: 9999px;"
    "  background-color: alpha(currentColor, 0.1); }\n"
    "menubutton.turtle-window-control > button:hover image {"
    "  background-color: alpha(currentColor, 0.15); }\n"
    "menubutton.turtle-window-control > button:active image,"
    "menubutton.turtle-window-control > button:checked image {"
    "  background-color: alpha(currentColor, 0.3); }\n";

struct _CcTurtleButtonLayout {
    AdwBin parent_instance;

    GSettings *settings;
    char *key;

    GtkWidget *header;
    GtkWidget *hidden_row;
    /* The boxes of buttons: left and right of the title, and hidden. */
    GtkWidget *zones[N_SIDE_ZONES];
    GtkWidget *hidden_empty;

    guint rebuild_id;
};

G_DEFINE_FINAL_TYPE (CcTurtleButtonLayout, cc_turtle_button_layout, ADW_TYPE_BIN)

/* ---- the setting -------------------------------------------------------- */

static int
button_index (const char *name)
{
    for (guint i = 0; i < G_N_ELEMENTS (BUTTONS); i++) {
        if (g_strcmp0 (BUTTONS[i].name, name) == 0)
            return (int) i;
    }
    return -1;
}

typedef struct {
    /* Our buttons on each side, in order, and the other names. */
    GPtrArray *buttons[2];
    GPtrArray *extras[2];
} Layout;

static gboolean
layout_has (Layout *layout, const char *name)
{
    for (int s = 0; s < 2; s++) {
        for (guint i = 0; i < layout->buttons[s]->len; i++) {
            if (g_str_equal (g_ptr_array_index (layout->buttons[s], i), name))
                return TRUE;
        }
    }
    return FALSE;
}

static void
layout_parse (Layout *layout, const char *value)
{
    g_auto(GStrv) sides = g_strsplit (value != NULL ? value : "", ":", 2);
    guint n_sides = g_strv_length (sides);

    for (int s = 0; s < 2; s++) {
        layout->buttons[s] = g_ptr_array_new_with_free_func (g_free);
        layout->extras[s] = g_ptr_array_new_with_free_func (g_free);
    }

    for (guint s = 0; s < MIN (n_sides, 2); s++) {
        g_auto(GStrv) names = g_strsplit (sides[s], ",", -1);

        for (guint i = 0; names[i] != NULL; i++) {
            char *name = g_strstrip (names[i]);

            if (name[0] == '\0')
                continue;
            if (button_index (name) < 0)
                g_ptr_array_add (layout->extras[s], g_strdup (name));
            else if (!layout_has (layout, name))
                g_ptr_array_add (layout->buttons[s], g_strdup (name));
        }
    }
}

static void
layout_clear (Layout *layout)
{
    for (int s = 0; s < 2; s++) {
        g_clear_pointer (&layout->buttons[s], g_ptr_array_unref);
        g_clear_pointer (&layout->extras[s], g_ptr_array_unref);
    }
}

G_DEFINE_AUTO_CLEANUP_CLEAR_FUNC (Layout, layout_clear)

static void
append_names (GString *str, GPtrArray *names, gboolean *first)
{
    for (guint i = 0; i < names->len; i++) {
        if (!*first)
            g_string_append_c (str, ',');
        g_string_append (str, g_ptr_array_index (names, i));
        *first = FALSE;
    }
}

static char *
layout_to_string (Layout *layout)
{
    GString *str = g_string_new (NULL);
    gboolean first = TRUE;

    append_names (str, layout->buttons[SIDE_LEFT], &first);
    append_names (str, layout->extras[SIDE_LEFT], &first);
    g_string_append_c (str, ':');
    first = TRUE;
    append_names (str, layout->extras[SIDE_RIGHT], &first);
    append_names (str, layout->buttons[SIDE_RIGHT], &first);
    return g_string_free (str, FALSE);
}

static void
remove_name (GPtrArray *names, const char *name)
{
    for (guint i = 0; i < names->len; i++) {
        if (g_str_equal (g_ptr_array_index (names, i), name)) {
            g_ptr_array_remove_index (names, i);
            return;
        }
    }
}

/* Puts `name` on `side` at `index` among the buttons there (-1: last). */
static void
move_button (CcTurtleButtonLayout *self, const char *name, Side side, int index)
{
    g_autofree char *value = g_settings_get_string (self->settings, self->key);
    g_autofree char *new_value = NULL;
    g_auto(Layout) layout = { 0 };

    if (button_index (name) < 0)
        return;

    layout_parse (&layout, value);
    remove_name (layout.buttons[SIDE_LEFT], name);
    remove_name (layout.buttons[SIDE_RIGHT], name);
    if (side != SIDE_HIDDEN) {
        GPtrArray *buttons = layout.buttons[side];

        if (index < 0 || (guint) index > buttons->len)
            index = (int) buttons->len;
        g_ptr_array_insert (buttons, index, g_strdup (name));
    }

    new_value = layout_to_string (&layout);
    if (g_strcmp0 (value, new_value) != 0)
        g_settings_set_string (self->settings, self->key, new_value);
}

/* ---- the buttons -------------------------------------------------------- */

static GdkContentProvider *
on_drag_prepare (GtkDragSource *source, double x, double y, GtkWidget *chip)
{
    return gdk_content_provider_new_typed (G_TYPE_STRING,
                                           g_object_get_data (G_OBJECT (chip), "turtle-button"));
}

static void
on_drag_begin (GtkDragSource *source, GdkDrag *drag, GtkWidget *chip)
{
    g_autoptr(GdkPaintable) paintable = gtk_widget_paintable_new (chip);

    gtk_drag_source_set_icon (source, paintable,
                              gtk_widget_get_width (chip) / 2,
                              gtk_widget_get_height (chip) / 2);
}

static void
add_menu_item (GMenu *menu, const char *label, const char *name, Side side)
{
    g_autoptr(GMenuItem) item = g_menu_item_new (label, NULL);

    g_menu_item_set_action_and_target_value (item, "button-layout.move",
                                             g_variant_new ("(ss)", name, SIDE_NAMES[side]));
    g_menu_append_item (menu, item);
}

static GtkWidget *
chip_new (guint button, Side side)
{
    const char *name = BUTTONS[button].name;
    const char *label = _(BUTTONS[button].label);
    GtkWidget *chip = gtk_menu_button_new ();
    g_autoptr(GMenu) menu = g_menu_new ();
    GtkDragSource *source = gtk_drag_source_new ();

    gtk_menu_button_set_icon_name (GTK_MENU_BUTTON (chip), BUTTONS[button].icon);
    gtk_widget_set_tooltip_text (chip, label);
    gtk_accessible_update_property (GTK_ACCESSIBLE (chip),
                                    GTK_ACCESSIBLE_PROPERTY_LABEL, label, -1);
    gtk_widget_add_css_class (chip, "turtle-window-control");
    gtk_widget_set_valign (chip, GTK_ALIGN_CENTER);
    g_object_set_data_full (G_OBJECT (chip), "turtle-button", g_strdup (name), g_free);

    if (side != SIDE_LEFT)
        add_menu_item (menu, side == SIDE_HIDDEN ? _("Show on _Left") : _("Move _Left"), name, SIDE_LEFT);
    if (side != SIDE_RIGHT)
        add_menu_item (menu, side == SIDE_HIDDEN ? _("Show on _Right") : _("Move _Right"), name, SIDE_RIGHT);
    if (side != SIDE_HIDDEN)
        add_menu_item (menu, _("_Hide"), name, SIDE_HIDDEN);
    gtk_menu_button_set_menu_model (GTK_MENU_BUTTON (chip), G_MENU_MODEL (menu));

    /* In the capture phase, so the drag wins over the button's click. */
    gtk_event_controller_set_propagation_phase (GTK_EVENT_CONTROLLER (source), GTK_PHASE_CAPTURE);
    gtk_drag_source_set_actions (source, GDK_ACTION_MOVE);
    g_signal_connect (source, "prepare", G_CALLBACK (on_drag_prepare), chip);
    g_signal_connect (source, "drag-begin", G_CALLBACK (on_drag_begin), chip);
    gtk_widget_add_controller (chip, GTK_EVENT_CONTROLLER (source));

    return chip;
}

static void
clear_box (GtkWidget *box)
{
    GtkWidget *child;

    while ((child = gtk_widget_get_first_child (box)) != NULL)
        gtk_box_remove (GTK_BOX (box), child);
}

static void
rebuild (CcTurtleButtonLayout *self)
{
    g_autofree char *value = g_settings_get_string (self->settings, self->key);
    g_auto(Layout) layout = { 0 };
    gboolean any_hidden = FALSE;

    layout_parse (&layout, value);
    for (int z = 0; z < N_SIDE_ZONES; z++)
        clear_box (self->zones[z]);

    for (int s = 0; s < 2; s++) {
        for (guint i = 0; i < layout.buttons[s]->len; i++) {
            int b = button_index (g_ptr_array_index (layout.buttons[s], i));

            gtk_box_append (GTK_BOX (self->zones[s]), chip_new ((guint) b, (Side) s));
        }
    }
    for (guint b = 0; b < G_N_ELEMENTS (BUTTONS); b++) {
        if (layout_has (&layout, BUTTONS[b].name))
            continue;
        gtk_box_append (GTK_BOX (self->zones[SIDE_HIDDEN]), chip_new (b, SIDE_HIDDEN));
        any_hidden = TRUE;
    }
    gtk_widget_set_visible (self->hidden_empty, !any_hidden);
}

static gboolean
rebuild_idle (gpointer data)
{
    CcTurtleButtonLayout *self = data;

    self->rebuild_id = 0;
    rebuild (self);
    return G_SOURCE_REMOVE;
}

/* Later: the change may come from a button's own menu or drag. */
static void
queue_rebuild (CcTurtleButtonLayout *self)
{
    if (self->rebuild_id == 0)
        self->rebuild_id = g_idle_add (rebuild_idle, self);
}

/* ---- moving them -------------------------------------------------------- */

static void
on_move_activated (GSimpleAction *action, GVariant *parameter, gpointer data)
{
    CcTurtleButtonLayout *self = data;
    const char *name, *side_name;

    g_variant_get (parameter, "(&s&s)", &name, &side_name);
    for (int s = 0; s < N_SIDE_ZONES; s++) {
        if (g_str_equal (SIDE_NAMES[s], side_name))
            move_button (self, name, (Side) s, -1);
    }
}

/* Where among the buttons of `side` a drop at `x` (in the title bar's
 * coordinates) lands, leaving out the dragged one. */
static int
drop_index (CcTurtleButtonLayout *self, Side side, const char *name, double x)
{
    int index = 0;

    for (GtkWidget *chip = gtk_widget_get_first_child (self->zones[side]);
         chip != NULL; chip = gtk_widget_get_next_sibling (chip)) {
        graphene_point_t center = GRAPHENE_POINT_INIT (gtk_widget_get_width (chip) / 2.f, 0);
        graphene_point_t point;

        if (g_strcmp0 (g_object_get_data (G_OBJECT (chip), "turtle-button"), name) == 0)
            continue;
        if (gtk_widget_compute_point (chip, self->header, &center, &point) && point.x < x)
            index++;
    }
    return index;
}

static gboolean
on_header_drop (GtkDropTarget *target, const GValue *value, double x, double y, gpointer data)
{
    CcTurtleButtonLayout *self = data;
    const char *name = g_value_get_string (value);
    gboolean rtl = gtk_widget_get_direction (self->header) == GTK_TEXT_DIR_RTL;
    gboolean start = x < gtk_widget_get_width (self->header) / 2.0;
    Side side = start != rtl ? SIDE_LEFT : SIDE_RIGHT;
    int index = drop_index (self, side, name, x);

    /* Boxes run right to left in RTL. */
    if (rtl) {
        GtkWidget *chip;
        int count = 0;

        for (chip = gtk_widget_get_first_child (self->zones[side]); chip != NULL;
             chip = gtk_widget_get_next_sibling (chip)) {
            if (g_strcmp0 (g_object_get_data (G_OBJECT (chip), "turtle-button"), name) != 0)
                count++;
        }
        index = count - index;
    }

    move_button (self, name, side, index);
    return TRUE;
}

static gboolean
on_hidden_drop (GtkDropTarget *target, const GValue *value, double x, double y, gpointer data)
{
    move_button (CC_TURTLE_BUTTON_LAYOUT (data), g_value_get_string (value), SIDE_HIDDEN, -1);
    return TRUE;
}

static void
add_drop_target (GtkWidget *widget, GCallback callback, gpointer data)
{
    GtkDropTarget *target = gtk_drop_target_new (G_TYPE_STRING, GDK_ACTION_MOVE);

    g_signal_connect (target, "drop", callback, data);
    gtk_widget_add_controller (widget, GTK_EVENT_CONTROLLER (target));
}

/* ---- widget ------------------------------------------------------------- */

static void
ensure_css (void)
{
    static gboolean loaded;
    GdkDisplay *display = gdk_display_get_default ();
    g_autoptr(GtkCssProvider) provider = NULL;

    if (loaded || display == NULL)
        return;
    loaded = TRUE;

    provider = gtk_css_provider_new ();
    gtk_css_provider_load_from_string (provider, CSS);
    gtk_style_context_add_provider_for_display (display, GTK_STYLE_PROVIDER (provider),
                                                GTK_STYLE_PROVIDER_PRIORITY_APPLICATION);
}

static void
cc_turtle_button_layout_dispose (GObject *object)
{
    CcTurtleButtonLayout *self = CC_TURTLE_BUTTON_LAYOUT (object);

    g_clear_handle_id (&self->rebuild_id, g_source_remove);
    if (self->settings != NULL)
        g_signal_handlers_disconnect_by_data (self->settings, self);
    g_clear_object (&self->settings);

    G_OBJECT_CLASS (cc_turtle_button_layout_parent_class)->dispose (object);
}

static void
cc_turtle_button_layout_finalize (GObject *object)
{
    CcTurtleButtonLayout *self = CC_TURTLE_BUTTON_LAYOUT (object);

    g_free (self->key);

    G_OBJECT_CLASS (cc_turtle_button_layout_parent_class)->finalize (object);
}

static void
cc_turtle_button_layout_class_init (CcTurtleButtonLayoutClass *klass)
{
    GObjectClass *object_class = G_OBJECT_CLASS (klass);

    object_class->dispose = cc_turtle_button_layout_dispose;
    object_class->finalize = cc_turtle_button_layout_finalize;
}

static void
cc_turtle_button_layout_init (CcTurtleButtonLayout *self)
{
    GtkWidget *card = gtk_box_new (GTK_ORIENTATION_VERTICAL, 6);
    GtkWidget *title = gtk_label_new (_("Window Title"));
    GtkWidget *hidden_label = gtk_label_new (_("Hidden"));
    g_autoptr(GSimpleActionGroup) actions = g_simple_action_group_new ();
    g_autoptr(GSimpleAction) move = g_simple_action_new ("move", G_VARIANT_TYPE ("(ss)"));

    ensure_css ();

    for (int z = 0; z < N_SIDE_ZONES; z++)
        self->zones[z] = gtk_box_new (GTK_ORIENTATION_HORIZONTAL, 6);

    /* The title bar: left buttons, the title (centered, as in a header
     * bar), right buttons. */
    self->header = gtk_center_box_new ();
    gtk_widget_add_css_class (self->header, "turtle-title-bar-preview");
    gtk_label_set_ellipsize (GTK_LABEL (title), PANGO_ELLIPSIZE_END);
    gtk_widget_set_margin_start (title, 6);
    gtk_widget_set_margin_end (title, 6);
    gtk_widget_add_css_class (title, "heading");
    gtk_center_box_set_start_widget (GTK_CENTER_BOX (self->header), self->zones[SIDE_LEFT]);
    gtk_center_box_set_center_widget (GTK_CENTER_BOX (self->header), title);
    gtk_center_box_set_end_widget (GTK_CENTER_BOX (self->header), self->zones[SIDE_RIGHT]);
    add_drop_target (self->header, G_CALLBACK (on_header_drop), self);

    /* The hidden ones. */
    self->hidden_row = gtk_box_new (GTK_ORIENTATION_HORIZONTAL, 12);
    gtk_widget_add_css_class (self->hidden_row, "turtle-hidden-buttons");
    gtk_widget_add_css_class (hidden_label, "heading");
    self->hidden_empty = gtk_label_new (_("None"));
    gtk_widget_add_css_class (self->hidden_empty, "dim-label");
    gtk_box_append (GTK_BOX (self->hidden_row), hidden_label);
    gtk_box_append (GTK_BOX (self->hidden_row), self->zones[SIDE_HIDDEN]);
    gtk_box_append (GTK_BOX (self->hidden_row), self->hidden_empty);
    add_drop_target (self->hidden_row, G_CALLBACK (on_hidden_drop), self);

    gtk_widget_add_css_class (card, "card");
    gtk_widget_add_css_class (card, "turtle-button-layout");
    gtk_box_append (GTK_BOX (card), self->header);
    gtk_box_append (GTK_BOX (card), self->hidden_row);
    adw_bin_set_child (ADW_BIN (self), card);

    g_signal_connect (move, "activate", G_CALLBACK (on_move_activated), self);
    g_action_map_add_action (G_ACTION_MAP (actions), G_ACTION (move));
    gtk_widget_insert_action_group (GTK_WIDGET (self), "button-layout", G_ACTION_GROUP (actions));
}

GtkWidget *
cc_turtle_button_layout_new (GSettings  *settings,
                             const char *key)
{
    CcTurtleButtonLayout *self = g_object_new (CC_TYPE_TURTLE_BUTTON_LAYOUT, NULL);
    g_autofree char *signal = g_strdup_printf ("changed::%s", key);

    self->settings = g_object_ref (settings);
    self->key = g_strdup (key);
    g_signal_connect_swapped (settings, signal, G_CALLBACK (queue_rebuild), self);
    rebuild (self);
    return GTK_WIDGET (self);
}
