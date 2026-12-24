/* cc-turtle-choice-row.c
 *
 * Like CcSplitRow (panels/common/cc-split-row.c, Mouse & Touchpad's Scroll
 * Direction), but with any number of options: pictures side by side, each
 * with a title and a subtitle. It builds the same widget tree with the same
 * style classes ("split-row", "illustrated", box.activatable), but has no
 * radios (there is little room): the selected option gets an accent
 * background instead. With no title the row's empty header is hidden, so
 * the pictures start at the top of the row.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

#include "cc-turtle-choice-row.h"

#include "cc-mask-paintable.h"

typedef struct {
    GtkWidget *box;
    CcMaskPaintable *mask;
} Option;

static const char CSS[] =
    "row.turtle-choice-row box.activatable.selected {"
    "  background-color: var(--accent-bg-color);"
    "  color: var(--accent-fg-color);"
    "}"
    "row.turtle-choice-row box.activatable.selected:hover {"
    "  background-color: color-mix(in srgb, var(--accent-bg-color) 88%, var(--accent-fg-color));"
    "}"
    "row.turtle-choice-row box.activatable:focus-visible {"
    "  outline: 2px solid var(--accent-color);"
    "  outline-offset: -2px;"
    "}"
    "row.turtle-choice-row box.activatable.selected:focus-visible {"
    "  outline-color: var(--accent-fg-color);"
    "  outline-offset: -4px;"
    "}"
    "row.turtle-choice-row box.activatable.selected .subtitle {"
    "  opacity: 0.85;"
    "}"
    "row.turtle-choice-row.content box.contents {"
    "  margin-top: 3px;"
    "}";

struct _CcTurtleChoiceRow {
    CcContentRow parent;

    GtkBox *options_box;
    GArray *options; /* Option */
    guint selected;
    gboolean compact;
};

G_DEFINE_FINAL_TYPE (CcTurtleChoiceRow, cc_turtle_choice_row, CC_TYPE_CONTENT_ROW);

enum {
    PROP_0,
    PROP_SELECTED,
    PROP_COMPACT,
    N_PROPS,
};

static GParamSpec *props[N_PROPS];

static Option *
option_at (CcTurtleChoiceRow *self, guint i)
{
    return &g_array_index (self->options, Option, i);
}

static void
sync_selected (CcTurtleChoiceRow *self)
{
    for (guint i = 0; i < self->options->len; i++) {
        Option *option = option_at (self, i);
        gboolean on = i == self->selected;

        if (on)
            gtk_widget_add_css_class (option->box, "selected");
        else
            gtk_widget_remove_css_class (option->box, "selected");
        gtk_accessible_update_state (GTK_ACCESSIBLE (option->box), GTK_ACCESSIBLE_STATE_CHECKED, on, -1);
    }
}

static int
index_of_box (CcTurtleChoiceRow *self, GtkWidget *box)
{
    for (guint i = 0; i < self->options->len; i++) {
        if (option_at (self, i)->box == box)
            return (int) i;
    }
    return -1;
}

/* WebM illustrations play while hovered, as in CcSplitRow. */
static void
on_option_enter_cb (CcMaskPaintable *mask)
{
    GdkPaintable *paintable = cc_mask_paintable_get_paintable (mask);

    if (GTK_IS_MEDIA_STREAM (paintable)) {
        gtk_media_stream_set_loop (GTK_MEDIA_STREAM (paintable), TRUE);
        gtk_media_stream_play (GTK_MEDIA_STREAM (paintable));
    }
}

static void
on_option_leave_cb (CcMaskPaintable *mask)
{
    GdkPaintable *paintable = cc_mask_paintable_get_paintable (mask);

    if (GTK_IS_MEDIA_STREAM (paintable)) {
        gtk_media_stream_set_loop (GTK_MEDIA_STREAM (paintable), FALSE);
        gtk_media_stream_pause (GTK_MEDIA_STREAM (paintable));
    }
}

static void
on_option_released_cb (GtkGestureClick *gesture, int n_press, double x, double y, CcTurtleChoiceRow *self)
{
    GtkWidget *box = gtk_event_controller_get_widget (GTK_EVENT_CONTROLLER (gesture));
    int index = index_of_box (self, box);

    gtk_gesture_set_state (GTK_GESTURE (gesture), GTK_EVENT_SEQUENCE_CLAIMED);
    if (index >= 0 && gtk_widget_contains (box, x, y)) {
        gtk_widget_grab_focus (box);
        cc_turtle_choice_row_set_selected (self, (guint) index);
    }
}

static gboolean
on_option_key_pressed_cb (GtkEventControllerKey *controller, guint keyval, guint keycode,
                          GdkModifierType state, CcTurtleChoiceRow *self)
{
    GtkWidget *box = gtk_event_controller_get_widget (GTK_EVENT_CONTROLLER (controller));
    int index = index_of_box (self, box);

    if (index < 0 || (state & gtk_accelerator_get_default_mod_mask ()) != 0)
        return GDK_EVENT_PROPAGATE;

    switch (keyval) {
    case GDK_KEY_space:
    case GDK_KEY_KP_Space:
    case GDK_KEY_Return:
    case GDK_KEY_ISO_Enter:
    case GDK_KEY_KP_Enter:
        cc_turtle_choice_row_set_selected (self, (guint) index);
        return GDK_EVENT_STOP;
    default:
        return GDK_EVENT_PROPAGATE;
    }
}

static GtkWidget *
new_label (const char *text, const char *style, gboolean mnemonic)
{
    GtkWidget *label = gtk_label_new (NULL);

    if (mnemonic)
        gtk_label_set_text_with_mnemonic (GTK_LABEL (label), text);
    else
        gtk_label_set_text (GTK_LABEL (label), text);
    gtk_label_set_xalign (GTK_LABEL (label), 0.0);
    gtk_label_set_wrap (GTK_LABEL (label), TRUE);
    gtk_label_set_wrap_mode (GTK_LABEL (label), PANGO_WRAP_WORD_CHAR);
    gtk_widget_add_css_class (label, style);
    return label;
}

guint
cc_turtle_choice_row_add_option (CcTurtleChoiceRow *self, const char *title, const char *subtitle,
                                 const char *resource)
{
    Option option = { 0 };
    GtkWidget *frame, *picture, *labels, *texts, *title_label, *subtitle_label;
    GtkEventController *motion, *keys;
    GtkGesture *click;

    g_return_val_if_fail (CC_IS_TURTLE_CHOICE_ROW (self), 0);

    option.box = g_object_new (GTK_TYPE_BOX,
                               "orientation", GTK_ORIENTATION_VERTICAL,
                               "accessible-role", GTK_ACCESSIBLE_ROLE_RADIO,
                               "can-focus", TRUE,
                               "focusable", TRUE,
                               "receives-default", TRUE,
                               NULL);
    gtk_widget_add_css_class (option.box, "activatable");

    /* The picture, in a framed well. */
    option.mask = CC_MASK_PAINTABLE (cc_mask_paintable_new ());
    cc_mask_paintable_set_follow_accent (option.mask, TRUE);
    picture = g_object_new (GTK_TYPE_PICTURE,
                            "hexpand", TRUE,
                            "halign", GTK_ALIGN_CENTER,
                            "margin-top", 6, "margin-bottom", 6,
                            "margin-start", 6, "margin-end", 6,
                            "height-request", 128,
                            "paintable", option.mask,
                            NULL);
    if (resource != NULL && resource[0] != '\0')
        cc_mask_paintable_set_resource_scaled (option.mask, resource, GTK_WIDGET (self));
    frame = g_object_new (ADW_TYPE_BIN,
                          "margin-top", 9, "margin-bottom", 9,
                          "margin-start", 9, "margin-end", 9,
                          "child", picture,
                          NULL);
    gtk_widget_add_css_class (frame, "background");
    gtk_widget_add_css_class (frame, "frame");
    gtk_box_append (GTK_BOX (option.box), frame);

    /* Title and subtitle. */
    labels = g_object_new (GTK_TYPE_BOX, "margin-start", 12, "margin-end", 12, "margin-bottom", 9, NULL);
    texts = g_object_new (GTK_TYPE_BOX,
                          "orientation", GTK_ORIENTATION_VERTICAL,
                          "valign", GTK_ALIGN_CENTER,
                          NULL);
    gtk_widget_add_css_class (texts, "title");
    title_label = new_label (title, "title", TRUE);
    subtitle_label = new_label (subtitle, "subtitle", FALSE);
    gtk_label_set_mnemonic_widget (GTK_LABEL (title_label), option.box);
    gtk_box_append (GTK_BOX (texts), title_label);
    gtk_box_append (GTK_BOX (texts), subtitle_label);
    gtk_box_append (GTK_BOX (labels), texts);
    gtk_box_append (GTK_BOX (option.box), labels);

    gtk_accessible_update_relation (GTK_ACCESSIBLE (option.box),
                                    GTK_ACCESSIBLE_RELATION_LABELLED_BY, title_label, NULL,
                                    GTK_ACCESSIBLE_RELATION_DESCRIBED_BY, subtitle_label, NULL,
                                    -1);

    motion = gtk_event_controller_motion_new ();
    g_signal_connect_swapped (motion, "enter", G_CALLBACK (on_option_enter_cb), option.mask);
    g_signal_connect_swapped (motion, "leave", G_CALLBACK (on_option_leave_cb), option.mask);
    gtk_widget_add_controller (option.box, motion);

    click = gtk_gesture_click_new ();
    g_signal_connect (click, "released", G_CALLBACK (on_option_released_cb), self);
    gtk_widget_add_controller (option.box, GTK_EVENT_CONTROLLER (click));

    keys = gtk_event_controller_key_new ();
    g_signal_connect (keys, "key-pressed", G_CALLBACK (on_option_key_pressed_cb), self);
    gtk_widget_add_controller (option.box, keys);

    gtk_box_append (self->options_box, option.box);
    g_array_append_val (self->options, option);
    sync_selected (self);

    return self->options->len - 1;
}

guint
cc_turtle_choice_row_get_selected (CcTurtleChoiceRow *self)
{
    g_return_val_if_fail (CC_IS_TURTLE_CHOICE_ROW (self), 0);

    return self->selected;
}

void
cc_turtle_choice_row_set_selected (CcTurtleChoiceRow *self, guint selected)
{
    g_return_if_fail (CC_IS_TURTLE_CHOICE_ROW (self));

    if (self->selected == selected)
        return;

    self->selected = selected;
    sync_selected (self);
    g_object_notify_by_pspec (G_OBJECT (self), props[PROP_SELECTED]);
}

gboolean
cc_turtle_choice_row_get_compact (CcTurtleChoiceRow *self)
{
    g_return_val_if_fail (CC_IS_TURTLE_CHOICE_ROW (self), FALSE);

    return self->compact;
}

void
cc_turtle_choice_row_set_compact (CcTurtleChoiceRow *self, gboolean compact)
{
    g_return_if_fail (CC_IS_TURTLE_CHOICE_ROW (self));

    compact = !!compact;
    if (self->compact == compact)
        return;

    self->compact = compact;
    gtk_orientable_set_orientation (GTK_ORIENTABLE (self->options_box),
                                    compact ? GTK_ORIENTATION_VERTICAL : GTK_ORIENTATION_HORIZONTAL);
    gtk_box_set_spacing (self->options_box, compact ? 6 : 3);
    g_object_notify_by_pspec (G_OBJECT (self), props[PROP_COMPACT]);
}

/* Arrow keys move the selection, like CcSplitRow. */
static gboolean
cc_turtle_choice_row_focus (GtkWidget *widget, GtkDirectionType direction)
{
    CcTurtleChoiceRow *self = CC_TURTLE_CHOICE_ROW (widget);
    gboolean is_rtl = gtk_widget_get_direction (widget) == GTK_TEXT_DIR_RTL;
    gboolean back = (direction == GTK_DIR_LEFT && !is_rtl) || (direction == GTK_DIR_RIGHT && is_rtl) ||
                    (self->compact && direction == GTK_DIR_UP);
    gboolean forward = (direction == GTK_DIR_RIGHT && !is_rtl) || (direction == GTK_DIR_LEFT && is_rtl) ||
                       (self->compact && direction == GTK_DIR_DOWN);
    gboolean is_tab = direction == GTK_DIR_TAB_FORWARD || direction == GTK_DIR_TAB_BACKWARD;
    GtkWidget *focus_child = gtk_widget_get_focus_child (widget);

    if (focus_child && is_tab)
        return FALSE;

    if (self->options->len > 0 && (back || forward)) {
        guint next = self->selected;

        if (back && next > 0)
            next--;
        else if (forward && next + 1 < self->options->len)
            next++;
        else if (focus_child)
            return FALSE;

        cc_turtle_choice_row_set_selected (self, next);
        return gtk_widget_grab_focus (option_at (self, next)->box);
    }

    return GTK_WIDGET_CLASS (cc_turtle_choice_row_parent_class)->focus (widget, direction);
}

static gboolean
cc_turtle_choice_row_grab_focus (GtkWidget *widget)
{
    CcTurtleChoiceRow *self = CC_TURTLE_CHOICE_ROW (widget);

    if (self->selected < self->options->len)
        return gtk_widget_grab_focus (option_at (self, self->selected)->box);
    return GTK_WIDGET_CLASS (cc_turtle_choice_row_parent_class)->grab_focus (widget);
}

static void
cc_turtle_choice_row_get_property (GObject *object, guint prop_id, GValue *value, GParamSpec *pspec)
{
    CcTurtleChoiceRow *self = CC_TURTLE_CHOICE_ROW (object);

    switch (prop_id) {
    case PROP_SELECTED:
        g_value_set_uint (value, self->selected);
        break;
    case PROP_COMPACT:
        g_value_set_boolean (value, self->compact);
        break;
    default:
        G_OBJECT_WARN_INVALID_PROPERTY_ID (object, prop_id, pspec);
    }
}

static void
cc_turtle_choice_row_set_property (GObject *object, guint prop_id, const GValue *value, GParamSpec *pspec)
{
    CcTurtleChoiceRow *self = CC_TURTLE_CHOICE_ROW (object);

    switch (prop_id) {
    case PROP_SELECTED:
        cc_turtle_choice_row_set_selected (self, g_value_get_uint (value));
        break;
    case PROP_COMPACT:
        cc_turtle_choice_row_set_compact (self, g_value_get_boolean (value));
        break;
    default:
        G_OBJECT_WARN_INVALID_PROPERTY_ID (object, prop_id, pspec);
    }
}

static void
cc_turtle_choice_row_finalize (GObject *object)
{
    CcTurtleChoiceRow *self = CC_TURTLE_CHOICE_ROW (object);

    for (guint i = 0; i < self->options->len; i++)
        g_object_unref (option_at (self, i)->mask);
    g_array_unref (self->options);

    G_OBJECT_CLASS (cc_turtle_choice_row_parent_class)->finalize (object);
}

static void
cc_turtle_choice_row_class_init (CcTurtleChoiceRowClass *klass)
{
    GObjectClass *object_class = G_OBJECT_CLASS (klass);
    GtkWidgetClass *widget_class = GTK_WIDGET_CLASS (klass);

    object_class->finalize = cc_turtle_choice_row_finalize;
    object_class->get_property = cc_turtle_choice_row_get_property;
    object_class->set_property = cc_turtle_choice_row_set_property;

    widget_class->focus = cc_turtle_choice_row_focus;
    widget_class->grab_focus = cc_turtle_choice_row_grab_focus;

    props[PROP_SELECTED] = g_param_spec_uint ("selected", NULL, NULL, 0, G_MAXUINT, 0,
                                              G_PARAM_READWRITE | G_PARAM_STATIC_STRINGS | G_PARAM_EXPLICIT_NOTIFY);
    props[PROP_COMPACT] = g_param_spec_boolean ("compact", NULL, NULL, FALSE,
                                                G_PARAM_READWRITE | G_PARAM_STATIC_STRINGS | G_PARAM_EXPLICIT_NOTIFY);
    g_object_class_install_properties (object_class, N_PROPS, props);
}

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

/* The header (title, subtitle) only shows with a title. */
static void
sync_header (CcTurtleChoiceRow *self)
{
    GtkWidget *title_label = cc_content_row_get_title_label (CC_CONTENT_ROW (self));
    GtkWidget *header = gtk_widget_get_parent (gtk_widget_get_parent (title_label));
    const char *title = adw_preferences_row_get_title (ADW_PREFERENCES_ROW (self));

    gtk_widget_set_visible (header, title != NULL && title[0] != '\0');
}

static void
cc_turtle_choice_row_init (CcTurtleChoiceRow *self)
{
    GtkWidget *title_label;

    self->options = g_array_new (FALSE, TRUE, sizeof (Option));

    self->options_box = g_object_new (GTK_TYPE_BOX,
                                      "accessible-role", GTK_ACCESSIBLE_ROLE_RADIO_GROUP,
                                      "hexpand", TRUE,
                                      "homogeneous", TRUE,
                                      "spacing", 3,
                                      NULL);
    cc_content_row_add_content (CC_CONTENT_ROW (self), GTK_WIDGET (self->options_box));

    gtk_widget_add_css_class (GTK_WIDGET (self), "split-row");
    gtk_widget_add_css_class (GTK_WIDGET (self), "illustrated");
    gtk_widget_add_css_class (GTK_WIDGET (self), "turtle-choice-row");
    ensure_css ();

    g_signal_connect (self, "notify::title", G_CALLBACK (sync_header), NULL);
    sync_header (self);

    title_label = cc_content_row_get_title_label (CC_CONTENT_ROW (self));
    gtk_accessible_update_relation (GTK_ACCESSIBLE (self->options_box),
                                    GTK_ACCESSIBLE_RELATION_LABELLED_BY, title_label, NULL, -1);
}
