/* cc-bluetooth-pair-dialog.c
 *
 * turtle-shell: see cc-bluetooth-pair-dialog.h.
 *
 * Looking for devices: libgnome-bluetooth starts and stops it with its
 * default-adapter-setup-mode property, and ignores a start while it thinks
 * it's still looking. It goes on thinking so when the search ended behind its
 * back (another app, the adapter), which is how a list of nearby devices went
 * stale until Bluetooth was turned off and on. So this always stops before it
 * starts, and starts again when BlueZ says it isn't looking any more.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

#include "cc-bluetooth-pair-dialog.h"

#include <glib/gi18n.h>

#include "cc-bluetooth-pin.h"

/* How often to check that BlueZ is still looking. */
#define SCAN_CHECK_SECONDS 3
/* A device that was just paired may not take a connection right away. */
#define CONNECT_RETRY_MS 500
#define CONNECT_TIMEOUT_US (3 * G_USEC_PER_SEC)

struct _CcBluetoothPairDialog {
    AdwDialog parent_instance;

    GtkStack *stack;
    GtkWidget *looking_box;
    GtkWidget *found_window;
    GtkListBox *found_list;
    GtkLabel *visible_label;
    GtkImage *progress_icon;
    GtkLabel *progress_title;
    GtkLabel *progress_body;
    GtkLabel *progress_code;
    GtkImage *ask_icon;
    GtkLabel *ask_title;
    GtkLabel *ask_body;
    GtkLabel *ask_code;
    GtkEntry *ask_entry;
    GtkButton *ask_accept;
    GtkImage *failed_icon;
    GtkLabel *failed_title;
    GtkWidget *failed_retry;

    CcBluetoothStore *store;
    GCancellable *cancellable;
    gboolean search;
    gboolean closed;

    guint scan_check_id; /* set while looking for devices */
    GHashTable *rows;    /* path → its row in the list */

    /* The device the user is pairing. */
    char *path;
    guint attempt; /* tells late answers of earlier attempts apart */
    gboolean paired;
    gint64 connect_deadline;
    guint connect_retry_id;

    /* A device that asked to pair by itself. */
    char *remote_path;

    /* The question on screen. */
    CcBluetoothAnswerFunc answer_func;
    gpointer answer_data;
    char *answer_path;
};

G_DEFINE_FINAL_TYPE (CcBluetoothPairDialog, cc_bluetooth_pair_dialog, ADW_TYPE_DIALOG)

static void show_search (CcBluetoothPairDialog *self);

static BluetoothClient *
get_client (CcBluetoothPairDialog *self)
{
    return cc_bluetooth_store_get_client (self->store);
}

/* ---- looking for devices ------------------------------------------------- */

static void
restart_scan (CcBluetoothPairDialog *self)
{
    g_object_set (get_client (self), "default-adapter-setup-mode", FALSE, NULL);
    g_object_set (get_client (self), "default-adapter-setup-mode", TRUE, NULL);
}

static gboolean
check_scan (gpointer data)
{
    CcBluetoothPairDialog *self = CC_BLUETOOTH_PAIR_DIALOG (data);
    gboolean looking;

    g_object_get (get_client (self), "default-adapter-setup-mode", &looking, NULL);
    if (!looking) {
        g_debug ("The search for Bluetooth devices ended, starting it again");
        restart_scan (self);
    }
    return G_SOURCE_CONTINUE;
}

static void
start_scan (CcBluetoothPairDialog *self)
{
    if (self->scan_check_id != 0 || !self->search || self->closed)
        return;
    restart_scan (self);
    self->scan_check_id = g_timeout_add_seconds (SCAN_CHECK_SECONDS, check_scan, self);
}

static void
stop_scan (CcBluetoothPairDialog *self)
{
    if (self->scan_check_id == 0)
        return;
    g_clear_handle_id (&self->scan_check_id, g_source_remove);
    g_object_set (get_client (self), "default-adapter-setup-mode", FALSE, NULL);
}

static void
sync_row (CcBluetoothPairDialog *self, GtkWidget *row, const char *path)
{
    g_autofree char *name = cc_bluetooth_store_get_name (self->store, path);
    g_autofree char *icon = cc_bluetooth_store_get_icon (self->store, path);

    adw_preferences_row_set_title (ADW_PREFERENCES_ROW (row), name);
    gtk_image_set_from_icon_name (g_object_get_data (G_OBJECT (row), "icon"), icon);
}

static GtkWidget *
create_row (const char *path)
{
    GtkWidget *row = adw_action_row_new ();
    GtkWidget *icon = gtk_image_new ();

    /* Names come from the devices: no markup. */
    adw_preferences_row_set_use_markup (ADW_PREFERENCES_ROW (row), FALSE);
    adw_action_row_set_title_lines (ADW_ACTION_ROW (row), 1);
    adw_action_row_add_prefix (ADW_ACTION_ROW (row), icon);
    gtk_list_box_row_set_activatable (GTK_LIST_BOX_ROW (row), TRUE);
    g_object_set_data (G_OBJECT (row), "icon", icon);
    g_object_set_data_full (G_OBJECT (row), "path", g_strdup (path), g_free);
    return row;
}

/* Devices are listed in the order they're found and stay where they are, so
 * nothing moves under the pointer. */
static void
sync_found (CcBluetoothPairDialog *self)
{
    g_auto(GStrv) nearby = cc_bluetooth_store_list_nearby (self->store);
    GHashTableIter iter;
    gpointer path, row;
    gboolean any;

    g_hash_table_iter_init (&iter, self->rows);
    while (g_hash_table_iter_next (&iter, &path, &row)) {
        if (cc_bluetooth_store_has_device (self->store, path) && !cc_bluetooth_store_is_paired (self->store, path)) {
            sync_row (self, row, path);
        } else {
            gtk_list_box_remove (self->found_list, row);
            g_hash_table_iter_remove (&iter);
        }
    }
    for (guint i = 0; nearby[i] != NULL; i++) {
        GtkWidget *added;

        if (g_hash_table_contains (self->rows, nearby[i]))
            continue;
        added = create_row (nearby[i]);
        sync_row (self, added, nearby[i]);
        gtk_list_box_append (self->found_list, added);
        g_hash_table_insert (self->rows, g_strdup (nearby[i]), added);
    }

    any = g_hash_table_size (self->rows) > 0;
    gtk_widget_set_visible (self->looking_box, !any);
    gtk_widget_set_visible (self->found_window, any);
}

static void
sync_visible_label (CcBluetoothPairDialog *self)
{
    g_autofree char *name = NULL;
    g_autofree char *text = NULL;

    g_object_get (get_client (self), "default-adapter-name", &name, NULL);
    if (name != NULL)
        /* Translators: %s is the name of this computer */
        text = g_strdup_printf (_("Visible as “%s” while this is open"), name);
    gtk_label_set_label (self->visible_label, text != NULL ? text : "");
}

/* ---- pages --------------------------------------------------------------- */

static void
show_search (CcBluetoothPairDialog *self)
{
    if (!self->search) {
        adw_dialog_force_close (ADW_DIALOG (self));
        return;
    }
    sync_found (self);
    sync_visible_label (self);
    gtk_stack_set_visible_child_name (self->stack, "search");
    start_scan (self);
}

static void
set_icon (CcBluetoothPairDialog *self, GtkImage *image, const char *path)
{
    g_autofree char *icon = cc_bluetooth_store_get_icon (self->store, path);

    gtk_image_set_from_icon_name (image, icon);
}

static void
show_progress (CcBluetoothPairDialog *self, const char *path, const char *body)
{
    g_autofree char *name = cc_bluetooth_store_get_name (self->store, path);
    /* Translators (both): %s is a device name like "MyPhone" */
    g_autofree char *title = g_strdup_printf (self->paired ? _("Connecting to %s…") : _("Pairing to %s…"), name);

    set_icon (self, self->progress_icon, path);
    gtk_label_set_label (self->progress_title, title);
    gtk_label_set_label (self->progress_body, body != NULL ? body : _("Keep it close and in pairing mode"));
    gtk_widget_set_visible (GTK_WIDGET (self->progress_code), FALSE);
    gtk_stack_set_visible_child_name (self->stack, "progress");
}

static void
show_failed (CcBluetoothPairDialog *self)
{
    g_autofree char *name = cc_bluetooth_store_get_name (self->store, self->path);
    /* Translators: %s is a device name like "MyPhone" */
    g_autofree char *title = g_strdup_printf (_("Couldn’t Pair to %s"), name);

    set_icon (self, self->failed_icon, self->path);
    gtk_label_set_label (self->failed_title, title);
    gtk_stack_set_visible_child_name (self->stack, "failed");
    gtk_widget_grab_focus (self->failed_retry);
}

/* ---- questions ----------------------------------------------------------- */

/* Gives the question's answer, if there's one on screen. */
static void
give_answer (CcBluetoothPairDialog *self, gboolean accepted, const char *text)
{
    CcBluetoothAnswerFunc func = g_steal_pointer (&self->answer_func);
    gpointer data = g_steal_pointer (&self->answer_data);

    g_clear_pointer (&self->answer_path, g_free);
    if (func != NULL)
        func (accepted, text, data);
}

static void
on_ask_accepted (CcBluetoothPairDialog *self)
{
    g_autoptr(CcBluetoothPairDialog) alive = g_object_ref (self);
    g_autofree char *path = g_strdup (self->answer_path);
    g_autofree char *text = NULL;

    if (self->answer_func == NULL)
        return;
    if (gtk_widget_get_visible (GTK_WIDGET (self->ask_entry)))
        text = g_strdup (gtk_editable_get_text (GTK_EDITABLE (self->ask_entry)));

    /* First the page, as the answer may bring the next question. */
    if (cc_bluetooth_pair_dialog_is_pairing (self, path)) {
        show_progress (self, path, NULL);
        give_answer (self, TRUE, text);
    } else {
        g_free (self->remote_path);
        self->remote_path = g_strdup (path);
        give_answer (self, TRUE, text);
        show_search (self);
    }
}

static void cancel_pairing (CcBluetoothPairDialog *self);

static void
on_ask_rejected (CcBluetoothPairDialog *self)
{
    g_autoptr(CcBluetoothPairDialog) alive = g_object_ref (self);
    gboolean pairing = cc_bluetooth_pair_dialog_is_pairing (self, self->answer_path);

    give_answer (self, FALSE, NULL);
    if (pairing)
        cancel_pairing (self);
    show_search (self);
}

static void
on_ask_entry_changed (CcBluetoothPairDialog *self)
{
    const char *text = gtk_editable_get_text (GTK_EDITABLE (self->ask_entry));

    gtk_widget_set_sensitive (GTK_WIDGET (self->ask_accept),
                              !gtk_widget_get_visible (GTK_WIDGET (self->ask_entry)) || *text != '\0');
}

/* ---- pairing ------------------------------------------------------------- */

typedef struct {
    CcBluetoothPairDialog *dialog;
    guint attempt;
} Attempt;

static Attempt *
attempt_new (CcBluetoothPairDialog *self)
{
    Attempt *attempt = g_new0 (Attempt, 1);

    attempt->dialog = g_object_ref (self);
    attempt->attempt = self->attempt;
    return attempt;
}

/* The dialog, when the attempt is still the one under way. */
static CcBluetoothPairDialog *
attempt_finish (Attempt *attempt)
{
    CcBluetoothPairDialog *self = attempt->dialog;
    gboolean current = attempt->attempt == self->attempt && !self->closed;

    g_free (attempt);
    if (!current)
        g_clear_object (&self);
    return self;
}

static void connect_device (CcBluetoothPairDialog *self);

/* Whether another device's question is on screen: it stays there until it's
 * answered, however the user's own pairing goes meanwhile. */
static gboolean
is_other_asking (CcBluetoothPairDialog *self)
{
    return self->answer_func != NULL && g_strcmp0 (self->answer_path, self->path) != 0;
}

static gboolean
on_connect_retry (gpointer data)
{
    CcBluetoothPairDialog *self = CC_BLUETOOTH_PAIR_DIALOG (data);

    self->connect_retry_id = 0;
    connect_device (self);
    return G_SOURCE_REMOVE;
}

static void
on_connected (GObject *source, GAsyncResult *res, gpointer data)
{
    g_autoptr(GError) error = NULL;
    gboolean done = bluetooth_client_connect_service_finish (BLUETOOTH_CLIENT (source), res, &error);
    g_autoptr(CcBluetoothPairDialog) self = attempt_finish (data);

    if (self == NULL)
        return;
    if (!done && !cc_bluetooth_store_is_connected (self->store, self->path)
        && g_get_monotonic_time () < self->connect_deadline) {
        self->connect_retry_id = g_timeout_add (CONNECT_RETRY_MS, on_connect_retry, self);
        return;
    }
    /* Paired is what was asked for: phones, for one, often have nothing to
     * connect to. It's in the list now, with its Connect button. */
    if (!done)
        g_debug ("Paired, but not connected to %s: %s", self->path, error->message);
    if (is_other_asking (self)) {
        /* What the window was opened for is done: it closes with the answer. */
        g_clear_pointer (&self->path, g_free);
        self->search = FALSE;
    } else {
        adw_dialog_force_close (ADW_DIALOG (self));
    }
}

static void
connect_device (CcBluetoothPairDialog *self)
{
    bluetooth_client_connect_service (get_client (self), self->path, TRUE, self->cancellable, on_connected,
                                      attempt_new (self));
}

static void
on_paired (GObject *source, GAsyncResult *res, gpointer data)
{
    g_autoptr(GError) error = NULL;
    g_autofree char *path = NULL;
    gboolean done = bluetooth_client_setup_device_finish (BLUETOOTH_CLIENT (source), res, &path, &error);
    g_autoptr(CcBluetoothPairDialog) self = attempt_finish (data);
    g_autofree char *remote_error = error != NULL ? g_dbus_error_get_remote_error (error) : NULL;

    if (self == NULL)
        return;
    if (!is_other_asking (self))
        give_answer (self, FALSE, NULL);
    if (!done && g_strcmp0 (remote_error, "org.bluez.Error.AlreadyExists") != 0) {
        g_message ("Bluetooth pairing with %s failed: %s", path, error->message);
        self->attempt++;
        if (is_other_asking (self))
            g_clear_pointer (&self->path, g_free);
        else
            show_failed (self);
        return;
    }

    self->paired = TRUE;
    if (!is_other_asking (self))
        show_progress (self, self->path, "");
    bluetooth_client_set_trusted (get_client (self), self->path, TRUE);
    self->connect_deadline = g_get_monotonic_time () + CONNECT_TIMEOUT_US;
    connect_device (self);
}

static void
start_pairing (CcBluetoothPairDialog *self, const char *path)
{
    g_autofree char *address = cc_bluetooth_store_get_address (self->store, path);
    g_autofree char *name = cc_bluetooth_store_get_original_name (self->store, path);
    g_autofree char *pin = cc_bluetooth_pin_lookup (cc_bluetooth_store_get_device_type (self->store, path), address,
                                                    name, NULL, NULL);
    char *new_path = g_strdup (path); /* may be self->path */

    g_free (self->path);
    self->path = new_path;
    self->attempt++;
    self->paired = FALSE;
    /* Looking for devices gets in the way of pairing. */
    stop_scan (self);
    show_progress (self, self->path, NULL);
    bluetooth_client_setup_device (get_client (self), self->path, g_strcmp0 (pin, "NULL") != 0, self->cancellable,
                                   on_paired, attempt_new (self));
}

static void
on_pairing_cancelled (GObject *source, GAsyncResult *res, gpointer data)
{
    g_autoptr(GError) error = NULL;
    g_autofree char *path = NULL;

    if (!bluetooth_client_cancel_setup_device_finish (BLUETOOTH_CLIENT (source), res, &path, &error))
        g_debug ("Cancelling the pairing with %s: %s", path, error->message);
}

static void
cancel_pairing (CcBluetoothPairDialog *self)
{
    if (self->path == NULL)
        return;
    self->attempt++;
    g_clear_handle_id (&self->connect_retry_id, g_source_remove);
    if (!self->paired)
        bluetooth_client_cancel_setup_device (get_client (self), self->path, NULL, on_pairing_cancelled, NULL);
    g_clear_pointer (&self->path, g_free);
}

static void
on_progress_cancelled (CcBluetoothPairDialog *self)
{
    if (self->path != NULL && self->paired) {
        /* It's paired already. */
        adw_dialog_force_close (ADW_DIALOG (self));
        return;
    }
    if (self->path == NULL && self->remote_path != NULL) {
        bluetooth_client_cancel_setup_device (get_client (self), self->remote_path, NULL, on_pairing_cancelled, NULL);
        g_clear_pointer (&self->remote_path, g_free);
    }
    cancel_pairing (self);
    show_search (self);
}

static void
on_failed_back (CcBluetoothPairDialog *self)
{
    g_clear_pointer (&self->path, g_free);
    show_search (self);
}

static void
on_failed_retry (CcBluetoothPairDialog *self)
{
    /* BlueZ forgets devices it hasn't heard of for a while. */
    if (cc_bluetooth_store_has_device (self->store, self->path))
        start_pairing (self, self->path);
    else
        on_failed_back (self);
}

static void
on_row_activated (CcBluetoothPairDialog *self, GtkListBoxRow *row)
{
    start_pairing (self, g_object_get_data (G_OBJECT (row), "path"));
}

static void
on_store_changed (CcBluetoothPairDialog *self)
{
    if (self->closed)
        return;
    if (!cc_bluetooth_store_get_powered (self->store)
        /* Another device paired with this computer. */
        || (self->remote_path != NULL && cc_bluetooth_store_is_paired (self->store, self->remote_path))) {
        adw_dialog_force_close (ADW_DIALOG (self));
        return;
    }
    sync_found (self);
    sync_visible_label (self);
}

/* -------------------------------------------------------------------------- */

static void
cc_bluetooth_pair_dialog_closed (AdwDialog *dialog)
{
    CcBluetoothPairDialog *self = CC_BLUETOOTH_PAIR_DIALOG (dialog);

    if (!self->closed) {
        gboolean failed = g_strcmp0 (gtk_stack_get_visible_child_name (self->stack), "failed") == 0;

        self->closed = TRUE;
        give_answer (self, FALSE, NULL);
        stop_scan (self);
        if (self->remote_path != NULL && !self->search && self->path == NULL
            && g_strcmp0 (gtk_stack_get_visible_child_name (self->stack), "progress") == 0
            && !cc_bluetooth_store_is_paired (self->store, self->remote_path))
            bluetooth_client_cancel_setup_device (get_client (self), self->remote_path, NULL, on_pairing_cancelled,
                                                  NULL);
        if (!failed)
            cancel_pairing (self);
        g_clear_handle_id (&self->connect_retry_id, g_source_remove);
        g_signal_handlers_disconnect_by_func (self->store, on_store_changed, self);
    }

    if (ADW_DIALOG_CLASS (cc_bluetooth_pair_dialog_parent_class)->closed != NULL)
        ADW_DIALOG_CLASS (cc_bluetooth_pair_dialog_parent_class)->closed (dialog);
}

static void
cc_bluetooth_pair_dialog_dispose (GObject *object)
{
    CcBluetoothPairDialog *self = CC_BLUETOOTH_PAIR_DIALOG (object);

    if (self->store != NULL) {
        give_answer (self, FALSE, NULL);
        stop_scan (self);
    }
    g_clear_handle_id (&self->connect_retry_id, g_source_remove);
    g_cancellable_cancel (self->cancellable);
    g_clear_object (&self->cancellable);
    g_clear_object (&self->store);
    g_clear_pointer (&self->rows, g_hash_table_unref);
    g_clear_pointer (&self->path, g_free);
    g_clear_pointer (&self->remote_path, g_free);
    gtk_widget_dispose_template (GTK_WIDGET (self), CC_TYPE_BLUETOOTH_PAIR_DIALOG);

    G_OBJECT_CLASS (cc_bluetooth_pair_dialog_parent_class)->dispose (object);
}

static void
cc_bluetooth_pair_dialog_class_init (CcBluetoothPairDialogClass *klass)
{
    GtkWidgetClass *widget_class = GTK_WIDGET_CLASS (klass);

    G_OBJECT_CLASS (klass)->dispose = cc_bluetooth_pair_dialog_dispose;
    ADW_DIALOG_CLASS (klass)->closed = cc_bluetooth_pair_dialog_closed;

    gtk_widget_class_set_template_from_resource (widget_class,
                                                 "/org/gnome/control-center/bluetooth/cc-bluetooth-pair-dialog.ui");

    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPairDialog, stack);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPairDialog, looking_box);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPairDialog, found_window);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPairDialog, found_list);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPairDialog, visible_label);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPairDialog, progress_icon);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPairDialog, progress_title);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPairDialog, progress_body);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPairDialog, progress_code);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPairDialog, ask_icon);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPairDialog, ask_title);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPairDialog, ask_body);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPairDialog, ask_code);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPairDialog, ask_entry);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPairDialog, ask_accept);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPairDialog, failed_icon);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPairDialog, failed_title);
    gtk_widget_class_bind_template_child (widget_class, CcBluetoothPairDialog, failed_retry);

    gtk_widget_class_bind_template_callback (widget_class, on_row_activated);
    gtk_widget_class_bind_template_callback (widget_class, on_progress_cancelled);
    gtk_widget_class_bind_template_callback (widget_class, on_ask_accepted);
    gtk_widget_class_bind_template_callback (widget_class, on_ask_rejected);
    gtk_widget_class_bind_template_callback (widget_class, on_ask_entry_changed);
    gtk_widget_class_bind_template_callback (widget_class, on_failed_back);
    gtk_widget_class_bind_template_callback (widget_class, on_failed_retry);
}

static void
cc_bluetooth_pair_dialog_init (CcBluetoothPairDialog *self)
{
    gtk_widget_init_template (GTK_WIDGET (self));

    self->cancellable = g_cancellable_new ();
    self->rows = g_hash_table_new_full (g_str_hash, g_str_equal, g_free, NULL);
}

CcBluetoothPairDialog *
cc_bluetooth_pair_dialog_new (CcBluetoothStore *store, gboolean search)
{
    CcBluetoothPairDialog *self = g_object_new (CC_TYPE_BLUETOOTH_PAIR_DIALOG, NULL);

    self->store = g_object_ref (store);
    self->search = search;
    g_signal_connect_object (store, "changed", G_CALLBACK (on_store_changed), self, G_CONNECT_SWAPPED);
    if (search)
        show_search (self);
    else
        adw_dialog_set_title (ADW_DIALOG (self), _("Bluetooth Request"));
    return self;
}

gboolean
cc_bluetooth_pair_dialog_is_pairing (CcBluetoothPairDialog *self, const char *path)
{
    return path != NULL && !self->closed && g_strcmp0 (self->path, path) == 0;
}

void
cc_bluetooth_pair_dialog_ask (CcBluetoothPairDialog *self,
                              const char            *path,
                              const char            *title,
                              const char            *body,
                              const char            *code,
                              const char            *text,
                              const char            *accept_label,
                              CcBluetoothAnswerFunc  func,
                              gpointer               data)
{
    give_answer (self, FALSE, NULL);
    self->answer_func = func;
    self->answer_data = data;
    self->answer_path = g_strdup (path);

    stop_scan (self);
    set_icon (self, self->ask_icon, path);
    gtk_label_set_label (self->ask_title, title);
    gtk_label_set_label (self->ask_body, body);
    gtk_label_set_label (self->ask_code, code != NULL ? code : "");
    gtk_widget_set_visible (GTK_WIDGET (self->ask_code), code != NULL);
    gtk_widget_set_visible (GTK_WIDGET (self->ask_entry), text != NULL);
    gtk_editable_set_text (GTK_EDITABLE (self->ask_entry), text != NULL ? text : "");
    on_ask_entry_changed (self);
    gtk_button_set_label (self->ask_accept, accept_label);
    gtk_stack_set_visible_child_name (self->stack, "ask");
    adw_dialog_set_default_widget (ADW_DIALOG (self), GTK_WIDGET (self->ask_accept));
    if (text != NULL)
        gtk_widget_grab_focus (GTK_WIDGET (self->ask_entry));
    else
        gtk_widget_grab_focus (GTK_WIDGET (self->ask_accept));
}

void
cc_bluetooth_pair_dialog_show_code (CcBluetoothPairDialog *self,
                                    const char            *path,
                                    const char            *body,
                                    const char            *code,
                                    guint                  n_entered)
{
    const char *rest = g_utf8_offset_to_pointer (code, MIN (n_entered, g_utf8_strlen (code, -1)));
    g_autofree char *entered = g_strndup (code, rest - code);
    /* What was typed already fades. */
    g_autofree char *markup = g_markup_printf_escaped ("<span alpha=\"40%%\">%s</span>%s", entered, rest);

    if (!cc_bluetooth_pair_dialog_is_pairing (self, path)) {
        g_free (self->remote_path);
        self->remote_path = g_strdup (path);
    }
    stop_scan (self);
    show_progress (self, path, body);
    gtk_label_set_markup (self->progress_code, *entered != '\0' ? markup : rest);
    gtk_widget_set_visible (GTK_WIDGET (self->progress_code), TRUE);
}

void
cc_bluetooth_pair_dialog_withdraw (CcBluetoothPairDialog *self)
{
    gboolean remote = self->path == NULL;

    give_answer (self, FALSE, NULL);
    /* The end of the user's own pairing comes with its result. */
    if (remote) {
        g_clear_pointer (&self->remote_path, g_free);
        show_search (self);
    }
}
