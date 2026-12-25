/* -*- mode: C; c-file-style: "gnu"; indent-tabs-mode: nil; -*- */

/*
 * turtle-shell: clicking a background window only brings it to the front
 * (Bring Forward), and dragging out of one leaves it where it is (Drag From
 * Behind). macOS style; js/ui/turtle/backgroundClick.js decides when.
 *
 * Clicks on app windows never reach the shell: Mutter's own Clutter event
 * filter (meta_display_init_events(), src/core/events.c) is the first one
 * installed and hands them to Wayland clients with CLUTTER_EVENT_STOP, and
 * Clutter runs filters in the order they were added. Mutter installs it with
 * clutter_event_add_filter(), which libmutter imports from
 * libmutter-clutter through its PLT. libshell is the first NEEDED library of
 * the gnome-shell binary, so the exported, unversioned definition below
 * comes first in the global lookup scope (the trick shell-scroll-hook.c
 * uses; never give libshell a version script or load it RTLD_LOCAL). For
 * that one call (no stage, made from libmutter) we install our own filter in
 * its place and call Mutter's from it. Every other caller gets the real
 * function.
 *
 * Our filter only acts while JS has set a handler and a primary button
 * press lands on a window with no compositor modifier (Super) held, no other
 * button down, no stage grab, and not from a pen or an emulated pointer.
 *
 * Bring Forward (the click handler): JS says whether to hold that click
 * back; if so we activate the window (focus, raise, user time: what Mutter
 * does on a click) and keep the press from Mutter, so the app never sees
 * it. Motions stay with us until the pointer moves past the drag threshold,
 * then the press is replayed into Mutter's filter and the drag goes on in
 * the app as usual (moving the window by its title bar, selecting text,
 * dragging a file out). A release with no replay is swallowed too.
 *
 * Drag From Behind (the drag handler): JS says whether the window should
 * come forward only once it is clear the press doesn't start a file drag.
 * Mutter focuses and raises a window only for a press it can tie to that
 * window (get_window_for_event() looks at the event's actor), so we hand it
 * the press with the stage as the actor: the app gets it as usual (its
 * Wayland pointer focus doesn't depend on the actor) and nothing is focused
 * or raised. Then the window is activated when the button is released, or
 * NOT_A_FILE_DRAG_MS after the pointer moved past the drag threshold with no
 * file drag started (selecting text, rubber-band selection), or right away
 * when Mutter starts moving or resizing it (then the window that had the focus
 * needs its size sent again, see restore_focused_size()). If the app starts a Wayland file
 * drag (MetaDnd's dnd-enter, which Mutter 51 emits for every drag despite
 * the "modal" in its handler names) the window stays where it is. With both
 * handlers saying yes, the click is held as for Bring Forward but nothing is
 * activated until the release, and a replayed press goes to the app the same
 * unfocused way.
 *
 * Super+click (the modified click handler): with the compositor modifier
 * held, Mutter starts moving the window instead of passing the press on. For
 * a window JS says yes for, the app gets it: handed over with the stage as
 * the actor, as above, Mutter doesn't tie it to the window. The handler
 * focuses it: Mutter has to find it focused if the app resizes it. Used by
 * picture-in-picture windows that are only there for the pointer while Super
 * is held (js/ui/turtle/pipHover.js).
 *
 * Everything else (scrolling, hover, keys, other buttons, drops onto the
 * window) passes straight on.
 *
 * TURTLE_DISABLE_BACKGROUND_CLICK_HOOK=1 leaves Mutter's filter alone.
 */

#define _GNU_SOURCE

#include "config.h"

#include <dlfcn.h>

#include <clutter/clutter.h>
#include <meta/display.h>
#include <meta/meta-backend.h>
#include <meta/meta-context.h>
#include <meta/meta-dnd.h>
#include <meta/meta-window-actor.h>
#include <meta/window.h>
#include <st/st.h>

#include "shell-background-click-private.h"

/* How long after the drag threshold a press that hasn't started a file drag
 * brings its window forward (apps start a drag on their own threshold, a
 * frame or two after ours). */
#define NOT_A_FILE_DRAG_MS 250

typedef guint (* AddFilterFunc) (ClutterStage           *stage,
                                 ClutterEventFilterFunc  func,
                                 GDestroyNotify          notify,
                                 gpointer                user_data);

typedef enum
{
  CLICK_IDLE,
  /* A press is held back; motions are swallowed until the drag threshold. */
  CLICK_HELD,
  /* The held press was replayed: the rest of the click goes to Mutter. */
  CLICK_REPLAYED,
  /* The window went away while held: swallow the release only. */
  CLICK_DROPPED,
} ClickState;

typedef struct
{
  ShellBackgroundClickFunc func;
  gpointer data;
  GDestroyNotify notify;
} Handler;

static struct {
  ShellBackgroundClickState state;

  ClutterEventFilterFunc mutter_func;
  gpointer mutter_data;

  Handler click_handler;
  Handler drag_handler;
  Handler modified_click_handler;

  ClickState click;
  ClutterEvent *press;
  ClutterActor *press_actor; /* weak */
  ClutterInputDevice *device; /* compared only, not dereferenced */
  guint button;
  float x, y;
  gboolean past_threshold;

  /* Drag From Behind: the window waiting to be activated. */
  MetaWindow *deferred; /* weak */
  MetaWindow *focused; /* weak; had the focus at the press */
  guint32 last_time;
  guint not_a_drag_id;
  MetaDnd *dnd;
  MetaDisplay *display;

  /* The type of the last event other than a crossing that went through our
   * filter. While a Wayland drag holds its input grab, Mutter's filter lets
   * events propagate and the grab gets them right after we return; ending
   * the drag drops the grab, which sends crossing events through the
   * filters before MetaDnd's dnd-leave. */
  ClutterEventType last_type;
} hook = {
  .state = SHELL_BACKGROUND_CLICK_UNINITIALIZED,
  .last_type = CLUTTER_NOTHING,
};

static void
clear_deferred (void)
{
  g_clear_handle_id (&hook.not_a_drag_id, g_source_remove);
  if (hook.deferred)
    g_object_remove_weak_pointer (G_OBJECT (hook.deferred),
                                  (gpointer *) &hook.deferred);
  hook.deferred = NULL;
  g_clear_weak_pointer (&hook.focused);
}

/* Brings the deferred window forward after all. */
static void
activate_deferred (guint32 time_ms)
{
  MetaWindow *window = hook.deferred;

  clear_deferred ();
  if (window && !meta_window_is_override_redirect (window))
    meta_window_activate (window, time_ms);
}

static void
clear_click (void)
{
  g_clear_pointer (&hook.press, clutter_event_free);
  if (hook.press_actor)
    g_object_remove_weak_pointer (G_OBJECT (hook.press_actor),
                                  (gpointer *) &hook.press_actor);
  hook.press_actor = NULL;
  hook.device = NULL;
  hook.past_threshold = FALSE;
  hook.click = CLICK_IDLE;
  clear_deferred ();
}

static gboolean
forward (const ClutterEvent *event,
         ClutterActor       *event_actor)
{
  return hook.mutter_func (event, event_actor, hook.mutter_data);
}

/* Hands an event to Mutter without tying it to a window: the app under the
 * pointer still gets it, but Mutter doesn't focus or raise anything. */
static gboolean
forward_unfocused (const ClutterEvent *event,
                   ClutterActor       *event_actor)
{
  ClutterActor *stage = event_actor ? clutter_actor_get_stage (event_actor) : NULL;

  return forward (event, stage ? stage : event_actor);
}

/* Hand the held press to Mutter after all, where it was pressed. */
static void
replay_press (void)
{
  if (!hook.press_actor)
    {
      hook.click = CLICK_DROPPED;
      clear_deferred ();
      return;
    }

  if (hook.deferred)
    forward_unfocused (hook.press, hook.press_actor);
  else
    forward (hook.press, hook.press_actor);
  hook.click = CLICK_REPLAYED;
}

static MetaWindow *
window_for_actor (ClutterActor *actor)
{
  /* Events land on a window's surface actors. */
  for (; actor; actor = clutter_actor_get_parent (actor))
    {
      if (META_IS_WINDOW_ACTOR (actor))
        return meta_window_actor_get_meta_window (META_WINDOW_ACTOR (actor));
    }

  return NULL;
}

static gboolean
is_plain_primary_press (const ClutterEvent *event,
                        ClutterActor       *event_actor,
                        MetaWindow         *window)
{
  ClutterModifierType state, grab_mods;
  ClutterStage *stage;

  if (clutter_event_get_button (event) != CLUTTER_BUTTON_PRIMARY)
    return FALSE;

  if (clutter_event_get_flags (event) & (CLUTTER_EVENT_FLAG_POINTER_EMULATED |
                                         CLUTTER_EVENT_FLAG_SYNTHETIC))
    return FALSE;

  if (clutter_event_get_device_tool (event))
    return FALSE;

  stage = CLUTTER_STAGE (clutter_actor_get_stage (event_actor));
  if (!stage || clutter_stage_get_grab_actor (stage))
    return FALSE;

  /* The press's own button is in the state already; any other means a
   * button was down before. */
  state = clutter_event_get_state (event);
  if (state & (CLUTTER_BUTTON2_MASK | CLUTTER_BUTTON3_MASK |
               CLUTTER_BUTTON4_MASK | CLUTTER_BUTTON5_MASK))
    return FALSE;

  /* Super+drag moves the window, Super+right-click opens its menu. */
  grab_mods = meta_display_get_compositor_modifiers (meta_window_get_display (window));
  if (grab_mods && (state & grab_mods))
    return FALSE;

  return !meta_window_is_override_redirect (window);
}

static gboolean
past_drag_threshold (const ClutterEvent *event)
{
  StSettings *settings = st_settings_get ();
  float x, y, dx, dy;
  int threshold;

  threshold = MAX (st_settings_get_drag_threshold (settings), 1);
  clutter_event_get_coords (event, &x, &y);
  dx = x - hook.x;
  dy = y - hook.y;

  return dx * dx + dy * dy >= (float) (threshold * threshold);
}

static gboolean
not_a_file_drag_cb (gpointer data)
{
  hook.not_a_drag_id = 0;
  activate_deferred (hook.last_time);

  return G_SOURCE_REMOVE;
}

/* The pointer moved past the drag threshold with the button down. */
static void
start_dragging (void)
{
  if (hook.past_threshold)
    return;

  hook.past_threshold = TRUE;
  if (hook.deferred && !hook.not_a_drag_id)
    {
      hook.not_a_drag_id = g_timeout_add (NOT_A_FILE_DRAG_MS, not_a_file_drag_cb, NULL);
      g_source_set_name_by_id (hook.not_a_drag_id, "[gnome-shell] turtle not a file drag");
    }
}

/* The app started a file drag: its window stays where it is. */
static void
on_dnd_enter (MetaDnd  *dnd,
              gpointer  user_data)
{
  clear_deferred ();
}

/* Mutter focuses a window as it starts resizing it. If it wasn't focused
 * already (it is, after any press Mutter ties to it), the window losing the
 * focus is told to take the size of the resized one: Mutter doesn't know yet
 * which window is resized, and is_drag_resizing_window() in
 * meta-window-wayland.c takes that for a match. This follows in the same
 * breath, so the app gets both at once, and keeps the size it has. */
static void
restore_focused_size (void)
{
  MtkRectangle rect;

  if (!hook.focused || hook.focused == hook.deferred ||
      meta_window_get_client_type (hook.focused) != META_WINDOW_CLIENT_TYPE_WAYLAND)
    return;

  meta_window_get_frame_rect (hook.focused, &rect);
  meta_window_move_resize_frame (hook.focused, FALSE,
                                 rect.x, rect.y, rect.width, rect.height);
}

/* Mutter moves or resizes the window (title bar drag, resize edge): it
 * comes forward at once. */
static void
on_grab_op_begin (MetaDisplay *display,
                  MetaWindow  *window,
                  MetaGrabOp   op,
                  gpointer     sprite,
                  gpointer     user_data)
{
  if (!hook.deferred || window != hook.deferred)
    return;

  if (op & META_GRAB_OP_WINDOW_DIR_MASK)
    restore_focused_size ();
  activate_deferred (hook.last_time);
}

static void
watch_display (MetaWindow *window)
{
  MetaDisplay *display = meta_window_get_display (window);
  MetaBackend *backend;

  if (hook.display)
    return;

  hook.display = display;
  g_signal_connect (display, "grab-op-begin", G_CALLBACK (on_grab_op_begin), NULL);

  backend = meta_context_get_backend (meta_display_get_context (display));
  hook.dnd = meta_backend_get_dnd (backend);
  if (hook.dnd)
    g_signal_connect (hook.dnd, "dnd-enter", G_CALLBACK (on_dnd_enter), NULL);
}

static void
defer_activation (MetaWindow *window,
                  guint32     time_ms)
{
  watch_display (window);
  clear_deferred ();
  hook.deferred = window;
  g_object_add_weak_pointer (G_OBJECT (window), (gpointer *) &hook.deferred);
  g_set_weak_pointer (&hook.focused,
                      meta_display_get_focus_window (meta_window_get_display (window)));
  hook.last_time = time_ms;
}

static gboolean
ask (Handler    *handler,
     MetaWindow *window)
{
  return handler->func && handler->func (window, handler->data);
}

/* Returns whether the press was dealt with; then *retval is the result. */
static gboolean
maybe_take_press (const ClutterEvent *event,
                  ClutterActor       *event_actor,
                  gboolean           *retval)
{
  MetaWindow *window;
  gboolean hold, defer;
  guint32 time_ms;

  if ((!hook.click_handler.func && !hook.drag_handler.func) || !event_actor)
    return FALSE;

  window = window_for_actor (event_actor);
  if (!window || !is_plain_primary_press (event, event_actor, window))
    return FALSE;

  hold = ask (&hook.click_handler, window);
  defer = ask (&hook.drag_handler, window);
  if (!hold && !defer)
    return FALSE;

  time_ms = clutter_event_get_time (event);
  hook.press = clutter_event_copy (event);
  hook.press_actor = event_actor;
  g_object_add_weak_pointer (G_OBJECT (event_actor),
                             (gpointer *) &hook.press_actor);
  hook.device = clutter_event_get_source_device (event);
  hook.button = clutter_event_get_button (event);
  clutter_event_get_coords (event, &hook.x, &hook.y);
  hook.past_threshold = FALSE;

  if (defer)
    defer_activation (window, time_ms);

  if (hold)
    {
      hook.click = CLICK_HELD;
      if (!defer)
        meta_window_activate (window, time_ms);
      *retval = CLUTTER_EVENT_STOP;
    }
  else
    {
      hook.click = CLICK_REPLAYED;
      *retval = forward_unfocused (event, event_actor);
    }

  return TRUE;
}

/* Whether the app gets this press although Super is held. */
static gboolean
wants_modified_click (const ClutterEvent *event,
                      ClutterActor       *event_actor)
{
  ClutterModifierType grab_mods;
  ClutterStage *stage;
  MetaWindow *window;

  if (!hook.modified_click_handler.func || !event_actor ||
      clutter_event_get_button (event) != CLUTTER_BUTTON_PRIMARY)
    return FALSE;

  stage = CLUTTER_STAGE (clutter_actor_get_stage (event_actor));
  if (!stage || clutter_stage_get_grab_actor (stage))
    return FALSE;

  window = window_for_actor (event_actor);
  if (!window || meta_window_is_override_redirect (window))
    return FALSE;

  grab_mods = meta_display_get_compositor_modifiers (meta_window_get_display (window));
  if (!grab_mods || (clutter_event_get_state (event) & grab_mods) != grab_mods)
    return FALSE;

  return ask (&hook.modified_click_handler, window);
}

static gboolean
background_click_filter (const ClutterEvent *event,
                         ClutterActor       *event_actor,
                         gpointer            user_data)
{
  ClutterEventType type = clutter_event_type (event);
  gboolean same_device, retval;

  if (type != CLUTTER_ENTER && type != CLUTTER_LEAVE)
    hook.last_type = type;

  if (hook.click == CLICK_IDLE)
    {
      if (type == CLUTTER_BUTTON_PRESS && maybe_take_press (event, event_actor, &retval))
        return retval;

      if (type == CLUTTER_BUTTON_PRESS && wants_modified_click (event, event_actor))
        return forward_unfocused (event, event_actor);

      return forward (event, event_actor);
    }

  same_device = clutter_event_get_source_device (event) == hook.device;
  if (same_device && clutter_event_get_time (event) != CLUTTER_CURRENT_TIME)
    hook.last_time = clutter_event_get_time (event);

  switch (type)
    {
    case CLUTTER_BUTTON_PRESS:
      if (!same_device)
        break;

      /* Our button again: its release got lost. Start over. */
      if (clutter_event_get_button (event) == hook.button)
        {
          clear_click ();
          return background_click_filter (event, event_actor, user_data);
        }

      /* Another button while holding: the user is doing something in
       * the app after all. */
      if (hook.click == CLICK_HELD)
        replay_press ();
      /* Mutter focuses the window for this press as usual. */
      clear_deferred ();
      break;

    case CLUTTER_MOTION:
      if (!same_device || hook.click == CLICK_DROPPED)
        break;

      if (!(clutter_event_get_state (event) & CLUTTER_BUTTON1_MASK))
        {
          /* The release never came by; forget the click. */
          clear_click ();
          break;
        }

      if (hook.past_threshold || !past_drag_threshold (event))
        {
          if (hook.click == CLICK_HELD)
            return CLUTTER_EVENT_STOP;
          break;
        }

      if (hook.click == CLICK_HELD)
        replay_press ();
      start_dragging ();
      break;

    case CLUTTER_BUTTON_RELEASE:
      if (!same_device || clutter_event_get_button (event) != hook.button)
        break;

      if (hook.click == CLICK_REPLAYED)
        {
          /* The app (or a drop) gets the release first, then the window
           * comes forward unless the press started a file drag. */
          retval = forward (event, event_actor);
          if (hook.deferred)
            activate_deferred (clutter_event_get_time (event));
          clear_click ();
          return retval;
        }

      /* A held click: it only brings the window forward. */
      if (hook.deferred)
        activate_deferred (clutter_event_get_time (event));
      clear_click ();
      return CLUTTER_EVENT_STOP;

    default:
      break;
    }

  return forward (event, event_actor);
}

/* The object (libmutter) a code address belongs to is the one that defines
 * meta_display_get_focus_window(). */
static gboolean
is_libmutter_address (const void *address)
{
  Dl_info caller, mutter;
  void *sym;

  sym = dlsym (RTLD_DEFAULT, "meta_display_get_focus_window");
  if (!sym || !dladdr (sym, &mutter) || !dladdr (address, &caller))
    return FALSE;

  return caller.dli_fbase == mutter.dli_fbase;
}

__attribute__ ((visibility ("default"), used, noinline)) guint
clutter_event_add_filter (ClutterStage           *stage,
                          ClutterEventFilterFunc  func,
                          GDestroyNotify          notify,
                          gpointer                user_data)
{
  static AddFilterFunc real = NULL;
  const void *caller = __builtin_return_address (0);

  if (!real)
    real = (AddFilterFunc) dlsym (RTLD_NEXT, "clutter_event_add_filter");
  if (!real)
    g_error ("turtle-background-click: cannot find Clutter's clutter_event_add_filter");

  if (stage || hook.mutter_func ||
      g_strcmp0 (g_getenv ("TURTLE_DISABLE_BACKGROUND_CLICK_HOOK"), "1") == 0 ||
      !is_libmutter_address (caller))
    return real (stage, func, notify, user_data);

  hook.mutter_func = func;
  hook.mutter_data = user_data;

  return real (stage, background_click_filter, notify, user_data);
}

void
_shell_background_click_init (void)
{
  if (hook.state != SHELL_BACKGROUND_CLICK_UNINITIALIZED)
    return;

  if (g_strcmp0 (g_getenv ("TURTLE_DISABLE_BACKGROUND_CLICK_HOOK"), "1") == 0)
    {
      hook.state = SHELL_BACKGROUND_CLICK_DISABLED_ENV;
      g_message ("turtle-background-click: off (TURTLE_DISABLE_BACKGROUND_CLICK_HOOK=1)");
      return;
    }

  /* Mutter installs its filter while creating the display, before the
   * compositor starts the plugin. */
  if (!hook.mutter_func)
    {
      hook.state = SHELL_BACKGROUND_CLICK_NOT_INTERPOSED;
      g_warning ("turtle-background-click: Mutter's event filter was not "
                 "seen; clicks on background windows always go through");
      return;
    }

  hook.state = SHELL_BACKGROUND_CLICK_ACTIVE;
}

ShellBackgroundClickState
_shell_background_click_get_state (void)
{
  return hook.state;
}

static void
set_handler (Handler                  *handler,
             ShellBackgroundClickFunc  func,
             gpointer                  user_data,
             GDestroyNotify            notify)
{
  GDestroyNotify old_notify = handler->notify;
  gpointer old_data = handler->data;

  handler->func = func;
  handler->data = user_data;
  handler->notify = notify;

  if (old_notify)
    old_notify (old_data);
}

void
_shell_background_click_set_handler (ShellBackgroundClickFunc handler,
                                     gpointer                 user_data,
                                     GDestroyNotify           notify)
{
  set_handler (&hook.click_handler, handler, user_data, notify);
}

void
_shell_background_click_set_drag_handler (ShellBackgroundClickFunc handler,
                                          gpointer                 user_data,
                                          GDestroyNotify           notify)
{
  set_handler (&hook.drag_handler, handler, user_data, notify);
  if (!handler)
    clear_deferred ();
}

void
_shell_background_click_set_modified_handler (ShellBackgroundClickFunc handler,
                                              gpointer                 user_data,
                                              GDestroyNotify           notify)
{
  set_handler (&hook.modified_click_handler, handler, user_data, notify);
}

ClutterEventType
_shell_background_click_get_last_event_type (void)
{
  return hook.last_type;
}
